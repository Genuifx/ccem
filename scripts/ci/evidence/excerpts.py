"""Apply the same small compiler harness to the actual two revisions of each Rust fragment."""
import json
import os
import re
from subprocess import run
from evidence import BY_HASH, CASES, OUT, ROOT, git, record, digest


def pair(commit, file, extract, pattern, why, windows=False, extra=()):
    i = BY_HASH[commit]
    path = "apps/desktop/src-tauri/src/" + file + ".rs"
    repo_rev = CASES[i]["commit"]
    flags = ["--target", "x86_64-pc-windows-msvc"] if windows else []
    codes, diagnostics, hashes = [], [], []
    for rev, label in [(repo_rev, "control"), (repo_rev + "^", "parent")]:
        sample = extract(git("show", rev + ":" + path).decode())
        source = OUT / (commit + "-" + label + ".rs")
        source.write_text("#![allow(dead_code)]\n" + sample + "\n")
        hashes.append(digest(source.read_bytes()))
        result = run(["clippy-driver", "--edition=2021", "--crate-name", "probe",
                      "--crate-type", "lib", "--emit=metadata", "--out-dir", str(OUT),
                      "-D", "warnings", "--error-format=json", *flags, *extra, str(source)],
                     capture_output=True, text=True, timeout=30,
                     env={**os.environ, "CLIPPY_CONF_DIR": str(ROOT / "apps/desktop/src-tauri")} if extra else None)
        messages = [json.loads(line) for line in result.stderr.splitlines() if line.startswith("{")]
        diagnostics.append([(msg.get("code") or {}).get("code", "") for msg in messages
                            if msg.get("level") == "error" and msg.get("code")])
        codes.append(result.returncode)
    record(i, "rust-excerpt", pattern, *codes,
           hashes[0] != hashes[1] and not diagnostics[0] and pattern in diagnostics[1],
           path=path, target=flags[-1] if flags else "Linux", diagnostics=diagnostics, body=hashes,
           reason=why)


def grab(s,regex): return re.search(regex,s,re.M|re.S).group(0)
def line(s,needle): return next(t for t in s.splitlines() if needle in t)
def fun(s,name): return grab(s,r'^fn '+re.escape(name)+r'\(.*?^\}')
pair('8f0cd999','main',lambda s:'mod tauri {pub struct Manager; pub struct State;}\n'+line(s,'use tauri::')+'\nfn parse(_:State){}','unused_imports','unused Manager import')
pair('56d03033','crypto',lambda s:'struct Cipher; impl Cipher {fn encrypt_padded_mut<T>(&self,_:&mut [u8],_:usize)->Option<T>{None}} mod aes {pub mod cipher {pub mod block_padding {pub struct NoPadding;}}}\nfn run(mut buffer: Vec<u8>,cipher:Cipher){\n'+('\n'.join(t for t in s.splitlines() if 'let len = buffer.len()' in t or 'cipher.encrypt_padded_mut' in t).split('unwrap();')[0]+'unwrap();\n}'),'E0502','simultaneous mutable and immutable borrow of buffer')
pair('2d91cb6f','tray',lambda s:'mod config {pub struct CcemConfig;pub fn read_config(){}} mod tray {\n'+line(s,'use crate::config')+'\nfn caller(){config::read_config();}}','unused_imports','unused CcemConfig import')
pair('2035b992','tray',lambda s:'struct Session{working_dir:String}\nfn project(session: Session){\n'+grab(s,r'let project_name = session\s+\.working_dir\s+\.split\(.*?;')+'\nstd::hint::black_box(project_name);}','clippy::double_ended_iterator_last','last() on split path')
pair('53cce6d6','jsonl_watcher',lambda s:'fn sort(candidates:&mut [(u64,String)]){\n'+line(s,'candidates.sort_by')+'\n}','clippy::unnecessary_sort_by','unnecessary comparison sort')
pair('1039880b','skills',lambda s:'use std::path::{Path, PathBuf};\n type InstalledSkill=PathBuf; fn scan_skills_dir_with_options(_: &Path,_: &u8)->Vec<InstalledSkill>{vec![]} fn default_skill_scan_options(_: &str,_:&[String],_:Option<&str>)->u8{0}\n'+fun(s,'scan_skills_dir'),'clippy::ptr_arg','&PathBuf instead of &Path')
pair('433c6f7a','session_titles',lambda s:line(s,'const TITLE_MAX_CHARS:')+'\n'+fun(s,'sanitize_generated_title'),'clippy::manual_pattern_char_comparison','manual trim character comparison')
pair('6218a613','wecom/mod',lambda s:'struct Record;fn build_restricted_prompt(_: &str,_:&Record){} fn caller(user_intent:Option<String>,normalized:Record) {\n'+line(s,'let intent = user_intent.as_deref()')+'\n'+line(s,'build_restricted_prompt(' if 'build_restricted_prompt(' in s else '?')+'\n}','clippy::needless_borrow','extra reference to user intent')
pair('f7439a80','terminal',lambda s:'use std::path::PathBuf;static LOGIN_SHELL_PATHS:std::sync::OnceLock<Vec<PathBuf>>=std::sync::OnceLock::new();\n'+fun(s,'login_shell_paths'),'clippy::needless_return','redundant return on Windows',True)
def event(s,unused):
    block=s.split('.run(move |app_handle, event| {')[1].split('if let RunEvent::Exit = event')[0].removesuffix('else ')
    return 'struct Window;impl Window {fn show(&self)->Result<(),String>{Ok(())}fn set_focus(&self)->Result<(),String>{Ok(())}}struct Handle;impl Handle{fn get_webview_window(&self,_:&str)->Option<Window>{None}}enum RunEvent{Exit,Other,#[cfg(target_os="macos")] Reopen{}}\nfn run(app_handle: Handle,event: RunEvent){\n'+('let _=&app_handle;\n' if not unused else '')+block+'\nstd::hint::black_box(event);}'
pair('7d8288f0','main',lambda s:event(s,False),'E0599','macOS-only Reopen branch on Windows',True)
pair('26680ed5','main',lambda s:event(s,True),'unused_variables','unused app_handle on Windows',True)
pair('87f4184a','main',lambda s:grab(s,r'^    (?:#\[cfg\(unix\)\]\s*)?use std::os::unix::fs::symlink;'),'E0433','Unix symlink imports on Windows test build',True)
pair('2867ac2d','terminal',lambda s:'use std::fs;mod libc{pub const O_NOFOLLOW:i32=0;}fn probe(_: fs::File){}\n'+'\n'.join(re.findall(r'^(?:#\[cfg\((?:not\()?unix\)?\)\]\n)?fn create_secret_env_file_at\(.*?^\}',s,re.M|re.S)),'E0433','Unix-only secret file creation on Windows',True)
pair('5dd0157b','cron',lambda s:'fn validate_cron_expression(_: &str)->Result<(), String>{Ok(())}\n fn add(cron_expression: String)->Result<(), String>{\n'+grab(s,r'^    (?:if let Err\(e\) = validate_cron_expression\(&cron_expression\) \{\s*return Err\(e\);\s*\}|validate_cron_expression\(&cron_expression\)\?;)')+'\nOk(())}','clippy::question_mark','manual propagation instead of ?')
pair('a42fd53e','main',lambda s:'struct Window;impl Window{fn app_handle(&self)->&u8{&1}}mod tray{pub fn hide_tray_cockpit(_: &u8)->Result<(),String>{Ok(())}}\nfn check(window:&Window){\n'+grab(s,r'if let Err\(error\) = tray::hide_tray_cockpit\(&?window.app_handle\(\)\) \{.*?\n\s*\}')+'\n}','clippy::needless_borrow','duplicate reference to window app handle')
pair('121caa8c','browser/logs',lambda s:'fn clean(recent:&mut [(i64,String)]){\n'+line(s,'recent.sort_by')+'\n}','clippy::unnecessary_sort_by','unnecessary recent-log comparison sort')
pair('0cecb059','external_control',lambda s:s.split('use std::collections::HashMap;')[1].split('use std::io::')[0]+'\nfn get(_:fs::File){}','unused_imports','unconditional Unix OpenOptions import',True)
pair('af58e3ec','codex_migration',lambda s:'use std::{fs,path::Path,collections::BTreeSet};\n'+fun(s,'has_project_config_surface'),'clippy::match_like_matches_macro','boolean match on project config')
pair('cf63d5fb','analytics',lambda s:'fn convert(input:Option<String>)->String{input\n'+line(s,'unwrap_or_else(|| '+('format!("1970-' if 'format!("1970-' in s else '"1970-'))+'\n}','clippy::useless_format','format! without substitutions')
pair('fdb5b2ff','browser/login/capability_audit_sink',lambda s:'\n'.join(re.findall(r'^(?:#\[cfg\(unix\)\]\n)?use std::fs::.*?;',s,re.M))+'\nfn files(_:fs::File,_:OpenOptions){}','unused_imports','Unix-only File imported on Windows',True)
pair('eb890811','bin/ccem_cef_helper',lambda s:line(s,'fn run_subprocess(')+'\n'+grab(s,r'^    #\[cfg\(target_os = "macos"\)\]\n    let _sandbox = .*?\n    \}\);')+'\n}','unused_variables','unused sandbox parameter on Windows',True)
pair('3eccb3ff','browser/login/surface_commands',lambda s:'enum BrowserSurfaceReleaseArg{Hide,Close}\nfn release(disposition: BrowserSurfaceReleaseArg) -> Result<(), String>{\n'+grab(s,r'match disposition \{\s*BrowserSurfaceReleaseArg::Hide => \{.*?\n            \}')+'\nBrowserSurfaceReleaseArg::Close=>Ok(())\n}}','clippy::needless_return','redundant return in browser release')
pair('1a27af2d','doctor',lambda s:fun(s,'parse_top_sample'),'clippy::trim_split_whitespace','trim_start before split_whitespace')
pair('e779a1e5','team/engine',lambda s:'struct State{teams:Vec<Team>}struct Team;impl Team{fn interrupt_for_restart(&mut self)->bool{true}}\nfn check(state:&mut State)->bool{\n'+line(s,'state.teams.iter_mut().'+('fold(false' if 'state.teams.iter_mut().fold(false' in s else 'any('))+'\n}','clippy::unnecessary_fold','boolean restart fold')
pair('dc9c88e8','control_api',lambda s:'struct Session{updated_at: i64}\nfn order(sessions:&mut [Session]){\n'+line(s,'sessions.sort_by')+'\n}','clippy::unnecessary_sort_by','manual reverse session sort')
pair('6f8ad0ec','config',lambda s:'use std::path::{Path,PathBuf};\nfn check(path:&Path)->PathBuf{path.to_path_buf()}\nfn write('+grab(s,r'fn write_config_locked\(\s*config_path: &Path(?:Buf)?').split('(',1)[1]+'){let _=check(config_path);}','clippy::ptr_arg','&PathBuf in config writer')
pair('ad199fcb','browser/surface_coordinator',lambda s:'use std::sync::atomic::{AtomicU64,Ordering};static NEXT_LEASE_SERIAL:AtomicU64=AtomicU64::new(0);enum BrowserSurfaceCoordinatorError {LeaseIdExhausted}\n'+fun(s,'mint_lease_id'),'deprecated','deprecated AtomicU64::fetch_update')
pair('b6f3d3d2','session_references',lambda s:'struct Summary {updated_at:i64}fn list(summaries:&mut [Summary]){\n'+line(s,'summaries.sort_by')+'\n}','clippy::unnecessary_sort_by','manual reverse sort')
# CEF 150.0.0 bindings for Windows. The C integer differs from macOS.
bindings = """pub struct cef_event_flags_t(pub ::std::os::raw::c_int);
pub const EVENTFLAG_SHIFT_DOWN: cef_event_flags_t = cef_event_flags_t(2);"""
def flags(s):
    enum='mod cef{pub mod sys{#[allow(non_camel_case_types)]'+line(bindings,'pub struct cef_event_flags_t(')+'impl cef_event_flags_t {\n'+line(bindings,'pub const EVENTFLAG_SHIFT_DOWN:')+' }}}'
    return enum+'\n'+line(s,'const MODIFIER_SHIFT:')+'\nfn assert_abi(){\n'+grab(s,r'assert_eq!\(\s*MODIFIER_SHIFT,\s*cef::sys::cef_event_flags_t::EVENTFLAG_SHIFT_DOWN.0.*?\);')+'\n}'
pair('98560856','browser/login/cef/surface/host_shortcut',flags,'E0308','mismatched CEF Windows modifier ABI type',True)


def unix_test(s):
    test = grab(s, r'^    (?:#\[cfg\(unix\)\]\n    )?#\[test\]\n    fn install_key_unix_permissions_are_restricted.*?^    \}')
    # Only the platform gate and import are relevant. Omit all key handling.
    prefix = test.split("let dir =")[0].replace("#[test]", "")
    return prefix + line(test, "use std::os::unix::fs::PermissionsExt;") + "\n}"


pair('aa7a13d4', 'crypto', unix_test, 'E0433', 'Unix-only PermissionsExt import in a Windows test', True)

# Exercise production clippy.toml against the real URL-read expression. Supply
# just the Rust path and type signature needed to resolve the disallowed method.
tauri = OUT / "libtauri.rlib"
run(["rustc", "--crate-name", "tauri", "--crate-type=rlib", "-o", str(tauri), "-"],
    input=b"pub struct Webview; impl Webview {pub fn url(&self)->Result<String,String>{unimplemented!()}}",
    check=True, timeout=30)
pair("2eeff9a2", "browser", lambda s: """
struct Session { current_url: Option<String> }
fn before(webview: &tauri::Webview, session: &Session) -> Option<String> {
    let _ = (webview, session);
""" + line(s, "let before_url =") + "\n std::hint::black_box(before_url)\n}",
     "clippy::disallowed_methods", "synchronous Tauri webview URL read",
     extra=["--extern", f"tauri={tauri}"])


def pet_drag_monitor(source):
    # Preserve the conditional assignment and the declaration's attributes.
    # Rust drops the macOS block when compiling for Windows.
    declaration = "let mut dragging = is_pet_dragging();"
    before, after = source.split(declaration)
    block = before.rsplit("\n\n", 1)[1] + declaration + after.split("if PET_DOCUMENT_HIDDEN", 1)[0]
    return ("fn is_pet_dragging() -> bool { false }\nfn monitor() {\n" + block +
            "\nstd::hint::black_box(dragging);\n}")


pair("b2df5b07", "pet_window", pet_drag_monitor, "unused_mut",
     "Only the macOS monitor updates the dragging flag", windows=True)


def shell_exit():
    # Exercise the historical test with an actual bash exit 126 from a non-executable command.
    i = 326
    target = OUT / "ccem-missing-session-client"
    target.write_text("#!/bin/sh\n")
    target.chmod(0o600)
    code = run(["bash", "--noprofile", "--norc", "-c", '"$1"', "bash", target],
               capture_output=True, timeout=5).returncode
    assert code == 126
    path = "apps/desktop/src-tauri/src/tmux.rs"
    statuses, signals, bodies = [], [], []
    for parent in (False, True):
        rev = CASES[i]["commit"] + ("^" if parent else "")
        src = git("show", rev + ":" + path).decode()
        assertion = grab(src, r'assert!\(\s*error\.contains\("exit code 12[67]"\).*?"unexpected error: \{error\}"\s*\);')
        sample = '#[test] fn shell_exit() { let error = "session_command_exited: exit code %d";\n%s\n}' % (code, assertion)
        bodies.append(digest(sample.encode()))
        exe = OUT / "shell-test"
        run(["rustc", "--edition=2021", "--test", "-o", exe, "-"], input=sample.encode(), check=True, timeout=30)
        result = run([exe], capture_output=True, timeout=10, text=True)
        statuses.append(result.returncode)
        signals.append("unexpected error: session_command_exited: exit code 126" in result.stdout
                       if parent else "test shell_exit ... ok" in result.stdout)
    record(i, "shell-test-revision", "shell_exit", *statuses, all(signals) and bodies[0] != bodies[1],
           path=path, body=bodies, shell_code=code, tested=signals[0], assertion=signals[1])


shell_exit()
