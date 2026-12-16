//! Optional routing for a secure relay. Neither the CONNECT destination nor
//! the proxy replaces the origin used for TLS, host proof or pairing links.
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

#[derive(Default, Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RelayRoute {
    pub proxy_url: String,
    pub target_ip: String,
}

impl RelayRoute {
    pub fn validate(mut self, origin: &str) -> Result<Self, String> {
        self.proxy_url = self.proxy_url.trim().to_string();
        self.target_ip = self.target_ip.trim().to_string();
        if self.is_direct() {
            return Ok(self);
        }
        if !origin.starts_with("https://") {
            return Err("RELAY_ROUTE_HTTPS".into());
        }
        if !self.proxy_url.is_empty() {
            let proxy = self.proxy()?;
            self.proxy_url = proxy.origin().ascii_serialization();
        }
        if !self.target_ip.is_empty() && self.target_ip.parse::<IpAddr>().is_err() {
            return Err("RELAY_TARGET_INVALID".into());
        }
        Ok(self)
    }

    pub fn is_direct(&self) -> bool {
        self.proxy_url.is_empty() && self.target_ip.is_empty()
    }

    fn proxy(&self) -> Result<tauri::Url, &'static str> {
        let url = tauri::Url::parse(&self.proxy_url).map_err(|_| "RELAY_PROXY_INVALID")?;
        if url.scheme() != "http"
            || url.host().is_none()
            || url.port() == Some(0)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err("RELAY_PROXY_INVALID");
        }
        Ok(url)
    }

    pub fn dial(&self, origin: &str, timeout: Duration) -> Result<TcpStream, &'static str> {
        let relay = tauri::Url::parse(origin).map_err(|_| "RELAY_URL_INVALID")?;
        let port = relay.port().unwrap_or(443);
        let target = if self.target_ip.is_empty() {
            format!("{}:{port}", relay.host_str().ok_or("RELAY_URL_INVALID")?)
        } else {
            let ip = self
                .target_ip
                .parse::<IpAddr>()
                .map_err(|_| "RELAY_TARGET_INVALID")?;
            std::net::SocketAddr::new(ip, port).to_string()
        };
        let via_proxy = !self.proxy_url.is_empty();
        let endpoint = if via_proxy {
            let proxy = self.proxy()?;
            format!(
                "{}:{}",
                proxy.host_str().ok_or("RELAY_PROXY_INVALID")?,
                proxy.port().unwrap_or(80)
            )
        } else {
            target.clone()
        };
        let failure = if via_proxy {
            "RELAY_PROXY_FAILED"
        } else {
            "RELAY_UNREACHABLE"
        };
        let deadline = Instant::now() + timeout;
        let stream = endpoint
            .to_socket_addrs()
            .map_err(|_| failure)?
            .find_map(|addr| {
                TcpStream::connect_timeout(&addr, deadline.checked_duration_since(Instant::now())?)
                    .ok()
            })
            .ok_or(failure)?;
        stream
            .set_write_timeout(Some(timeout))
            .map_err(|_| failure)?;
        stream
            .set_read_timeout(Some(timeout))
            .map_err(|_| failure)?;
        stream.set_nodelay(true).map_err(|_| failure)?;
        if via_proxy {
            tunnel(&stream, &target, deadline)?;
            stream
                .set_read_timeout(Some(timeout))
                .map_err(|_| failure)?;
        }
        Ok(stream)
    }
}

fn tunnel(mut stream: &TcpStream, target: &str, deadline: Instant) -> Result<(), &'static str> {
    const FAILED: &str = "RELAY_PROXY_FAILED";
    write!(
        stream,
        "CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n"
    )
    .map_err(|_| FAILED)?;
    // Bound both total header bytes and time. TLS only starts after the blank line.
    let mut reader = BufReader::new(stream.take(16384));
    let mut header = Vec::new();
    loop {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .ok_or(FAILED)?;
        stream
            .set_read_timeout(Some(remaining))
            .map_err(|_| FAILED)?;
        let bytes = reader.fill_buf().map_err(|_| FAILED)?;
        if bytes.is_empty() {
            return Err(FAILED);
        }
        header.extend_from_slice(bytes);
        let len = bytes.len();
        reader.consume(len);
        if header.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let line = header.split(|b| *b == b'\n').next().ok_or(FAILED)?;
    let mut fields = std::str::from_utf8(line)
        .map_err(|_| FAILED)?
        .split_whitespace();
    if !matches!(fields.next(), Some("HTTP/1.0" | "HTTP/1.1")) {
        return Err(FAILED);
    }
    match fields.next().and_then(|s| s.parse::<u16>().ok()) {
        Some(200..=299) => Ok(()),
        Some(407) => Err("RELAY_PROXY_AUTH"),
        _ => Err(FAILED),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    const ORIGIN: &str = "https://relay.invalid:8443";

    #[test]
    fn validates_before_saving() {
        let route = |proxy: &str, ip: &str| RelayRoute {
            proxy_url: proxy.into(),
            target_ip: ip.into(),
        };
        for bad in [
            "https://proxy",
            "http://user:secret@host",
            "http://host/path",
            "http://host:0",
            "127.0.0.1:7897",
        ] {
            assert!(route(bad, "").validate(ORIGIN).is_err());
        }
        assert!(route("", "example.com").validate(ORIGIN).is_err());
        assert!(route("http://proxy", "")
            .validate("http://localhost")
            .is_err());
        assert!(route("", "")
            .validate("http://localhost")
            .unwrap()
            .is_direct());
        assert_eq!(
            route(" http://localhost:7897/ ", "")
                .validate(ORIGIN)
                .unwrap()
                .proxy_url,
            "http://localhost:7897"
        );
    }

    #[test]
    fn connect_uses_only_authority_and_rejects_failed_or_incomplete_responses() {
        for (ip, authority, response, error) in [
            ("", "relay.invalid:8443", "HTTP/1.1 200 OK\r\n\r\n", None),
            (
                "100.64.0.1",
                "100.64.0.1:8443",
                "HTTP/1.0 200 OK\r\nx: y\r\n\r\n",
                None,
            ),
            (
                "::1",
                "[::1]:8443",
                "HTTP/1.1 407 Proxy Auth\r\n\r\n",
                Some("RELAY_PROXY_AUTH"),
            ),
            (
                "",
                "relay.invalid:8443",
                "HTTP/1.1 403 Forbidden\r\n\r\n",
                Some("RELAY_PROXY_FAILED"),
            ),
            (
                "",
                "relay.invalid:8443",
                "HTTP/1.1 200 OK\r\n",
                Some("RELAY_PROXY_FAILED"),
            ),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let route = RelayRoute {
                proxy_url: format!("http://{}", listener.local_addr().unwrap()),
                target_ip: ip.into(),
            }
            .validate(ORIGIN)
            .unwrap();
            let proxy = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let expected = format!("CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n\r\n");
                let mut request = vec![0; expected.len()];
                socket.read_exact(&mut request).unwrap();
                assert_eq!(request, expected.as_bytes());
                socket.write_all(response.as_bytes()).unwrap();
            });
            assert_eq!(route.dial(ORIGIN, Duration::from_secs(2)).err(), error);
            proxy.join().unwrap();
        }
    }
}
