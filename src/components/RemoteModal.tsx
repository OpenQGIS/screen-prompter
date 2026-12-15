import React, { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Smartphone, X, Copy, Check, Wifi } from "lucide-react";
import { RemoteInfo } from "../types";

interface RemoteModalProps {
  open: boolean;
  onClose: () => void;
  remoteInfo: RemoteInfo | null;
  connectedClients: number;
}

export const RemoteModal: React.FC<RemoteModalProps> = ({
  open,
  onClose,
  remoteInfo,
  connectedClients,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !remoteInfo?.url) return;
    QRCode.toDataURL(remoteInfo.url, {
      width: 220,
      margin: 2,
      color: {
        dark: "#111827",
        light: "#ffffff",
      },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(""));
  }, [open, remoteInfo?.url]);

  if (!open) return null;

  const handleCopy = () => {
    if (!remoteInfo?.url) return;
    navigator.clipboard.writeText(remoteInfo.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">
            <Smartphone size={18} />
            <span>手机扫码遥控</span>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
          {remoteInfo ? (
            <>
              <div className="qr-box">
                {qrDataUrl ? (
                  <img src={qrDataUrl} alt="手机遥控二维码" />
                ) : (
                  <div className="qr-placeholder">生成二维码中...</div>
                )}
              </div>

              <div className="remote-status-row">
                <Wifi size={14} />
                <span>
                  {connectedClients > 0
                    ? `已连接 ${connectedClients} 台设备`
                    : "请确保手机与电脑在同一 Wi-Fi 局域网下"}
                </span>
              </div>

              <div className="url-copy-row">
                <code>{remoteInfo.url}</code>
                <button className="copy-btn" onClick={handleCopy}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </button>
              </div>

              <p className="modal-hint">
                使用 iPhone 相机、安卓浏览器或微信扫一扫即可打开遥控器页面，无需安装任何 App。
              </p>
            </>
          ) : (
            <p className="modal-hint">
              局域网遥控服务仅在桌面客户端（Tauri）运行模式下可用。
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
