use serde::{Deserialize, Serialize};
use std::net::{Ipv4Addr, UdpSocket};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, RwLock,
};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncState {
    pub title: String,
    pub current_index: usize,
    pub total_segments: usize,
    pub is_playing: bool,
    pub stealth_mode: bool,
    pub click_through: bool,
    pub current_text: String,
    pub next_text: String,
}

impl Default for RemoteSyncState {
    fn default() -> Self {
        Self {
            title: "新建文稿".to_string(),
            current_index: 0,
            total_segments: 0,
            is_playing: false,
            stealth_mode: false,
            click_through: false,
            current_text: String::new(),
            next_text: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCommand {
    pub action: String,
    pub index: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub url: String,
    pub ip: String,
    pub port: u16,
    pub connected_clients: usize,
}

pub struct RemoteServerState {
    pub port: u16,
    pub state: Arc<RwLock<RemoteSyncState>>,
    pub tx: broadcast::Sender<String>,
    pub connected_clients: Arc<AtomicUsize>,
}

impl RemoteServerState {
    pub fn info(&self) -> RemoteInfo {
        let ip = detect_lan_ip();
        RemoteInfo {
            url: format!("http://{}:{}", ip, self.port),
            ip,
            port: self.port,
            connected_clients: self.connected_clients.load(Ordering::SeqCst),
        }
    }

    pub fn update_state(&self, new_state: RemoteSyncState) {
        if let Ok(json) = serde_json::to_string(&new_state) {
            if let Ok(mut guard) = self.state.write() {
                *guard = new_state;
            }
            let _ = self.tx.send(json);
        }
    }
}

fn is_real_lan_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    // Standard RFC1918 private LAN ranges (excludes 198.18.x.x / 28.0.x.x VPN TUN fake IPs)
    (o[0] == 192 && o[1] == 168)
        || (o[0] == 10)
        || (o[0] == 172 && (16..=31).contains(&o[1]))
}

fn detect_lan_ip() -> String {
    // 1. On macOS, query physical Wi-Fi / Ethernet interfaces (en0..en8) first so VPN utun interfaces are ignored
    #[cfg(target_os = "macos")]
    {
        for iface in ["en0", "en1", "en2", "en3", "en4", "en5", "en6", "en7", "en8"] {
            if let Ok(out) = std::process::Command::new("ipconfig")
                .args(["getifaddr", iface])
                .output()
            {
                if out.status.success() {
                    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if let Ok(ip) = s.parse::<Ipv4Addr>() {
                        if is_real_lan_ipv4(ip) {
                            return ip.to_string();
                        }
                    }
                }
            }
        }
    }

    // 2. Try UDP route to a LAN broadcast/private destination (avoids VPN default route to 8.8.8.8 when possible)
    for target in ["192.168.1.1:80", "10.0.0.1:80", "172.16.0.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(addr) = socket.local_addr() {
                    if let std::net::IpAddr::V4(ip) = addr.ip() {
                        if is_real_lan_ipv4(ip) {
                            return ip.to_string();
                        }
                    }
                }
            }
        }
    }

    // 3. Fallback to standard UDP 8.8.8.8 trick
    if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = socket.local_addr() {
                return addr.ip().to_string();
            }
        }
    }

    "127.0.0.1".to_string()
}

pub fn start_remote_server(app: AppHandle) -> Arc<RemoteServerState> {
    let state = Arc::new(RwLock::new(RemoteSyncState::default()));
    let (tx, _) = broadcast::channel::<String>(64);
    let connected_clients = Arc::new(AtomicUsize::new(0));

    let std_listener = std::net::TcpListener::bind("0.0.0.0:18620")
        .or_else(|_| std::net::TcpListener::bind("0.0.0.0:0"))
        .expect("failed to bind local remote server");
    let port = std_listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(18620);
    std_listener
        .set_nonblocking(true)
        .expect("failed to set nonblocking");

    let server_state = Arc::new(RemoteServerState {
        port,
        state: state.clone(),
        tx: tx.clone(),
        connected_clients: connected_clients.clone(),
    });

    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::from_std(std_listener) {
            Ok(l) => l,
            Err(_) => return,
        };

        loop {
            let (stream, _) = match listener.accept().await {
                Ok(pair) => pair,
                Err(_) => continue,
            };

            let app_clone = app.clone();
            let state_clone = state.clone();
            let tx_clone = tx.clone();
            let clients_clone = connected_clients.clone();

            tokio::spawn(async move {
                handle_connection(stream, app_clone, state_clone, tx_clone, clients_clone).await;
            });
        }
    });

    server_state
}

async fn handle_connection(
    mut stream: TcpStream,
    app: AppHandle,
    state: Arc<RwLock<RemoteSyncState>>,
    tx: broadcast::Sender<String>,
    clients: Arc<AtomicUsize>,
) {
    let mut buf = Vec::with_capacity(4096);
    let mut temp = [0u8; 2048];
    let header_end;

    loop {
        match stream.read(&mut temp).await {
            Ok(0) => return,
            Ok(n) => {
                buf.extend_from_slice(&temp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
                if buf.len() > 32768 {
                    return;
                }
            }
            Err(_) => return,
        }
    }

    let (method, clean_path, content_length) = {
        let header_str = String::from_utf8_lossy(&buf[..header_end]);
        let mut lines = header_str.lines();
        let request_line = match lines.next() {
            Some(l) => l,
            None => return,
        };
        let mut parts = request_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_string();
        let raw_path = parts.next().unwrap_or("/");
        let clean_path = raw_path.split('?').next().unwrap_or("/").to_string();

        let mut content_length: usize = 0;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                if k.eq_ignore_ascii_case("content-length") {
                    content_length = v.trim().parse().unwrap_or(0);
                }
            }
        }
        (method, clean_path, content_length)
    };

    while buf.len() < header_end + content_length {
        match stream.read(&mut temp).await {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&temp[..n]),
            Err(_) => return,
        }
    }

    let body = &buf[header_end..buf.len().min(header_end + content_length)];

    match (method.as_str(), clean_path.as_str()) {
        ("GET", "/") | ("GET", "/index.html") => {
            send_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                REMOTE_HTML.as_bytes(),
            )
            .await;
        }
        ("GET", "/favicon.ico") => {
            send_response(&mut stream, "204 No Content", "image/x-icon", b"").await;
        }
        ("GET", "/api/state") => {
            let json = state
                .read()
                .ok()
                .and_then(|s| serde_json::to_string(&*s).ok())
                .unwrap_or_else(|| "{}".to_string());
            send_response(
                &mut stream,
                "200 OK",
                "application/json; charset=utf-8",
                json.as_bytes(),
            )
            .await;
        }
        ("POST", "/api/cmd") => {
            if let Ok(cmd) = serde_json::from_slice::<RemoteCommand>(body) {
                let _ = app.emit("remote-command", cmd);
                send_response(
                    &mut stream,
                    "200 OK",
                    "application/json; charset=utf-8",
                    br#"{"ok":true}"#,
                )
                .await;
            } else {
                send_response(
                    &mut stream,
                    "400 Bad Request",
                    "application/json; charset=utf-8",
                    br#"{"ok":false}"#,
                )
                .await;
            }
        }
        ("GET", "/api/events") => {
            let headers = concat!(
                "HTTP/1.1 200 OK\r\n",
                "Content-Type: text/event-stream\r\n",
                "Cache-Control: no-cache\r\n",
                "Connection: keep-alive\r\n",
                "Access-Control-Allow-Origin: *\r\n\r\n"
            );
            if stream.write_all(headers.as_bytes()).await.is_err() {
                return;
            }
            let _ = stream.flush().await;

            let count = clients.fetch_add(1, Ordering::SeqCst) + 1;
            let _ = app.emit("remote-clients-changed", count);

            let initial_json = state
                .read()
                .ok()
                .and_then(|s| serde_json::to_string(&*s).ok())
                .unwrap_or_else(|| "{}".to_string());
            let init_msg = format!("data: {}\n\n", initial_json);
            if stream.write_all(init_msg.as_bytes()).await.is_err() {
                let count = clients.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
                let _ = app.emit("remote-clients-changed", count);
                return;
            }
            let _ = stream.flush().await;

            let mut rx = tx.subscribe();
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));

            loop {
                tokio::select! {
                    msg = rx.recv() => {
                        match msg {
                            Ok(json) => {
                                let payload = format!("data: {}\n\n", json);
                                if stream.write_all(payload.as_bytes()).await.is_err() {
                                    break;
                                }
                                let _ = stream.flush().await;
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(_) => break,
                        }
                    }
                    _ = interval.tick() => {
                        if stream.write_all(b": ping\n\n").await.is_err() {
                            break;
                        }
                        let _ = stream.flush().await;
                    }
                }
            }

            let count = clients.fetch_sub(1, Ordering::SeqCst).saturating_sub(1);
            let _ = app.emit("remote-clients-changed", count);
        }
        ("OPTIONS", _) => {
            let resp = concat!(
                "HTTP/1.1 204 No Content\r\n",
                "Access-Control-Allow-Origin: *\r\n",
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n",
                "Access-Control-Allow-Headers: Content-Type\r\n",
                "Connection: close\r\n\r\n"
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
        _ => {
            send_response(
                &mut stream,
                "404 Not Found",
                "text/plain; charset=utf-8",
                b"Not Found",
            )
            .await;
        }
    }
}

async fn send_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    let _ = stream.write_all(header.as_bytes()).await;
    let _ = stream.write_all(body).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

const REMOTE_HTML: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<title>录屏提词器 · 手机遥控</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #0f1115;
    color: #f3f4f6;
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
    padding: 16px;
    gap: 14px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 4px 2px;
  }
  .title { font-size: 16px; font-weight: 600; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 65%; }
  .badge {
    font-size: 12px;
    padding: 4px 10px;
    border-radius: 999px;
    background: #1f2430;
    color: #93c5fd;
    font-weight: 600;
  }
  .card {
    background: #171b24;
    border: 1px solid #262c3a;
    border-radius: 16px;
    padding: 16px;
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-y: auto;
  }
  .label { font-size: 12px; color: #6b7280; font-weight: 600; letter-spacing: 0.5px; }
  .current { font-size: 20px; line-height: 1.55; color: #38bdf8; font-weight: 600; white-space: pre-wrap; }
  .next { font-size: 15px; line-height: 1.5; color: #9ca3af; white-space: pre-wrap; }
  .controls { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  button {
    border: none;
    border-radius: 14px;
    padding: 18px 12px;
    font-size: 17px;
    font-weight: 600;
    color: #fff;
    background: #252b3b;
    cursor: pointer;
    transition: transform 0.08s ease, background 0.15s ease;
  }
  button:active { transform: scale(0.97); }
  .primary { background: #007aff; grid-column: span 2; padding: 20px; font-size: 19px; }
  .play { background: #10b981; }
  .play.active { background: #f59e0b; }
  .sub-row { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; }
  .sub-btn { padding: 12px 8px; font-size: 13px; background: #1c212e; color: #d1d5db; }
  .sub-btn.on { background: #1e3a5f; color: #93c5fd; }
</style>
</head>
<body>
  <div class="top">
    <div class="title" id="docTitle">录屏提词器</div>
    <div class="badge" id="progress">连接中...</div>
  </div>

  <div class="card">
    <div class="label">当前段落</div>
    <div class="current" id="currentText">等待同步...</div>
    <div class="label" style="margin-top:8px;">下一段预览</div>
    <div class="next" id="nextText">-</div>
  </div>

  <div class="controls">
    <button class="primary" onclick="send('next')">下一段 ↓</button>
    <button onclick="send('prev')">↑ 上一段</button>
    <button id="playBtn" class="play" onclick="send('toggle_play')">开始定时滚动</button>
  </div>

  <div class="sub-row">
    <button class="sub-btn" onclick="send('reset')">回到开头</button>
    <button id="stealthBtn" class="sub-btn" onclick="send('toggle_stealth')">录屏模式</button>
    <button id="clickBtn" class="sub-btn" onclick="send('toggle_click_through')">鼠标穿透</button>
  </div>

<script>
  function render(s) {
    document.getElementById('docTitle').textContent = s.title || '录屏提词器';
    const idx = s.totalSegments > 0 ? (s.currentIndex + 1) : 0;
    document.getElementById('progress').textContent = '第 ' + idx + ' / ' + (s.totalSegments || 0) + ' 段';
    document.getElementById('currentText').textContent = s.currentText || '（暂无内容）';
    document.getElementById('nextText').textContent = s.nextText || '（已是最后一段）';
    const playBtn = document.getElementById('playBtn');
    playBtn.textContent = s.isPlaying ? '暂停滚动' : '开始定时滚动';
    playBtn.className = s.isPlaying ? 'play active' : 'play';
    document.getElementById('stealthBtn').className = s.stealthMode ? 'sub-btn on' : 'sub-btn';
    document.getElementById('clickBtn').className = s.clickThrough ? 'sub-btn on' : 'sub-btn';
  }

  function send(action, index) {
    fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, index })
    }).catch(() => {});
  }

  fetch('/api/state').then(r => r.json()).then(render).catch(() => {});

  const es = new EventSource('/api/events');
  es.onmessage = (e) => {
    try { render(JSON.parse(e.data)); } catch (_) {}
  };
  es.onerror = () => {
    document.getElementById('progress').textContent = '重连中...';
  };
</script>
</body>
</html>
"#;
