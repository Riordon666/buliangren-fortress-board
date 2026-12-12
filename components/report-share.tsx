"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Eye, Share2, X } from "lucide-react";

export function ReportShare({ weekId, eventDate }: { weekId: number; eventDate: string }) {
  const href = `/api/reports/${weekId}/image`;
  const filename = `fortress-report-${eventDate}.png`;
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<{ url: string; shareFile?: File } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let url = "";
    async function prepare() {
      try {
        const response = await fetch(href, { signal: controller.signal });
        if (!response.ok || !response.headers.get("content-type")?.includes("image/png")) throw new Error();
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        const file = typeof File !== "undefined" ? new File([blob], filename, { type: blob.type }) : null;
        setPreview({ url, shareFile: file && navigator.canShare?.({ files: [file] }) ? file : undefined });
      } catch {
        if (!controller.signal.aborted) setError("战报图加载失败，请刷新后重试。");
      }
    }
    void prepare();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, href, filename]);

  async function share() {
    if (!preview?.shareFile) return;
    try {
      await navigator.share({ files: [preview.shareFile], title: "不良人 · 每周要塞战报" });
    } catch (reason) {
      if (!(reason instanceof Error && reason.name === "AbortError")) setError("当前浏览器无法分享，请下载图片后发送。");
    }
  }

  return (
    <div className="report-actions">
      <button type="button" className="secondary-button" onClick={() => {
        dialog.current?.showModal();
        setOpen(true);
      }}><Eye size={18} />预览战报图</button>
      <a className="primary-button" href={href} download={filename}><Download size={18} />下载本周战报图</a>
      <dialog ref={dialog} className="report-preview" aria-label="战报图预览" onClose={() => {
        setOpen(false);
        setPreview(null);
        setError("");
      }}>
        <div className="report-preview-head">
          <strong>{eventDate} 战报</strong>
          <button type="button" onClick={() => dialog.current?.close()} aria-label="关闭预览"><X size={21} /></button>
        </div>
        {preview ? <>
          <img src={preview.url} alt="本期要塞战报图" width={1200} height={1400} />
          <div className="report-actions">
            {preview.shareFile && <button className="secondary-button" type="button" onClick={share}><Share2 size={18} />分享</button>}
            <a className="primary-button" href={preview.url} download={filename}><Download size={18} />保存图片</a>
          </div>
        </> : !error && <p role="status">正在准备战报…</p>}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </div>
  );
}
