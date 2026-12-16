//! Files a paired phone attaches from its own storage. Each chunk is one relay
//! RPC (`ccem.workspace.uploadFile`); chunks must arrive in order and the
//! completed file lands at `~/.ccem/attachments/uploads/<uploadId>/<name>`,
//! whose absolute path the phone then attaches like a local file.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

pub const MAX_UPLOAD_BYTES: u64 = 50 * 1024 * 1024;
/// Raw bytes per chunk. The chunk is base64'd, then the sealed message is
/// base64url'd again (~1.78x total), and inbound sealed frames are capped at
/// `MAX_INBOUND_SEALED_CHARS` (720 KiB) in `connection.rs`.
pub const MAX_CHUNK_BYTES: usize = 360 * 1024;
const MAX_NAME_CHARS: usize = 120;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadChunkParams {
    upload_id: String,
    name: String,
    total_bytes: u64,
    offset: u64,
    data: String,
}

pub fn default_upload_root() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join(".ccem")
        .join("attachments")
        .join("uploads")
}

fn valid_upload_id(id: &str) -> bool {
    (8..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Keep only a plain file name: no separators, no leading dots, bounded length.
fn sanitize_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && *c != ':')
        .take(MAX_NAME_CHARS)
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').trim().to_string();
    if cleaned.is_empty() { "file".to_string() } else { cleaned }
}

pub fn write_chunk(root: &Path, params: Value) -> Result<Value, String> {
    let params: UploadChunkParams =
        serde_json::from_value(params).map_err(|error| format!("Invalid params: {error}"))?;
    if !valid_upload_id(&params.upload_id) {
        return Err("Invalid uploadId".to_string());
    }
    if params.total_bytes == 0 || params.total_bytes > MAX_UPLOAD_BYTES {
        return Err(format!("File must be between 1 byte and {} MB", MAX_UPLOAD_BYTES / 1024 / 1024));
    }
    let bytes = STANDARD
        .decode(params.data.trim())
        .map_err(|error| format!("Invalid chunk data: {error}"))?;
    if bytes.len() > MAX_CHUNK_BYTES || params.offset + bytes.len() as u64 > params.total_bytes {
        return Err("Chunk exceeds the declared size".to_string());
    }

    let dir = root.join(&params.upload_id);
    let name = sanitize_name(&params.name);
    let final_path = dir.join(&name);
    let part_path = dir.join(format!(".{name}.part"));
    fs::create_dir_all(&dir).map_err(|error| format!("Failed to create upload dir: {error}"))?;

    let current = fs::metadata(&part_path).map(|meta| meta.len()).unwrap_or(0);
    if params.offset != current {
        return Err(format!("Out-of-order chunk: expected offset {current}"));
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&part_path)
        .map_err(|error| format!("Failed to open upload: {error}"))?;
    file.write_all(&bytes).map_err(|error| format!("Failed to write upload: {error}"))?;
    let received = current + bytes.len() as u64;

    if received < params.total_bytes {
        return Ok(json!({ "received": received, "complete": false }));
    }
    fs::rename(&part_path, &final_path).map_err(|error| format!("Failed to finish upload: {error}"))?;
    Ok(json!({
        "received": received,
        "complete": true,
        "path": final_path.to_string_lossy(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(id: &str, name: &str, total: usize, offset: usize, data: &[u8]) -> Value {
        json!({ "uploadId": id, "name": name, "totalBytes": total, "offset": offset, "data": STANDARD.encode(data) })
    }

    #[test]
    fn uploads_in_order_and_confines_names() {
        let root = std::env::temp_dir().join(format!("ccem-uploads-{}", std::process::id()));
        let id = "abcdef12-3456";
        let first = write_chunk(&root, chunk(id, "../../etc/passwd", 6, 0, b"hel")).unwrap();
        assert_eq!(first["complete"], json!(false));
        // Out of order or overflowing chunks are refused.
        assert!(write_chunk(&root, chunk(id, "../../etc/passwd", 6, 0, b"hel")).is_err());
        assert!(write_chunk(&root, chunk(id, "../../etc/passwd", 6, 3, b"lo!!")).is_err());
        let done = write_chunk(&root, chunk(id, "../../etc/passwd", 6, 3, b"lo!")).unwrap();
        let path = PathBuf::from(done["path"].as_str().unwrap());
        assert_eq!(path, root.join(id).join("passwd"));
        assert_eq!(fs::read(&path).unwrap(), b"hello!");
        assert!(write_chunk(&root, chunk("../x", "a", 1, 0, b"a")).is_err());
        assert!(write_chunk(&root, chunk(id, "a", (MAX_UPLOAD_BYTES + 1) as usize, 0, b"a")).is_err());
        assert_eq!(sanitize_name(".."), "file");
        assert_eq!(sanitize_name("报告.pdf"), "报告.pdf");
        let _ = fs::remove_dir_all(root);
    }
}
