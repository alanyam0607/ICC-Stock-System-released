import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Loader2, X } from 'lucide-react';
import { fetchPublicCourseScrc, publicScrcStatus, type PublicCoursePerson } from '../lib/publicCourseScrc';

export function PublicCourseScrcBadge({
  provided,
  onView,
  tutorName,
}: {
  provided?: boolean;
  onView?: () => void;
  tutorName: string;
}) {
  const tone =
    provided === true
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
      : provided === false
        ? 'border-amber-200 bg-amber-50 text-amber-800'
        : 'border-gray-200 bg-gray-50 text-gray-600';
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>
        SCRC {publicScrcStatus(provided)}
      </span>
      {onView && (
        <button
          type="button"
          onClick={onView}
          aria-label={`查看 ${tutorName} 的 SCRC`}
          className="min-h-11 rounded-lg px-2 text-xs font-semibold text-teal-700 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          查看 SCRC
        </button>
      )}
    </span>
  );
}

export function PublicCourseScrcDialog({
  courseId,
  sessionId,
  person,
  tutorName,
  onClose,
}: {
  courseId: string;
  sessionId: string;
  person: PublicCoursePerson;
  tutorName: string;
  onClose: () => void;
}) {
  const key = `${courseId}\0${sessionId}\0${person.id}\0${person.scrc_ref || ''}`;
  const [document, setDocument] = useState<{ key: string; url?: string; error?: string }>({ key });
  const [imageFailed, setImageFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null),
    closeButton = useRef<HTMLButtonElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const current = document.key === key ? document : { key };

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setDocument({ key });
    setImageFailed(false);
    void fetchPublicCourseScrc({ courseId, sessionId, ref: person.scrc_ref || '' }, controller.signal)
      .then((url) => {
        if (active && !controller.signal.aborted) setDocument({ key, url });
      })
      .catch((error) => {
        if (active && !controller.signal.aborted)
          setDocument({ key, error: error instanceof Error ? error.message : '暫時未能讀取文件。' });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [courseId, sessionId, person.id, person.scrc_ref, key]);

  useEffect(() => {
    const opener = window.document.activeElement as HTMLElement | null;
    closeButton.current?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button, a[href]') || []);
      const first = controls[0],
        last = controls.at(-1);
      if (
        first &&
        last &&
        ((!event.shiftKey && window.document.activeElement === last) ||
          (event.shiftKey && window.document.activeElement === first))
      ) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => {
      window.removeEventListener('keydown', keyboard);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const isPdf = current.url ? /\.pdf$/i.test(new URL(current.url).pathname) : false;
  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="public-scrc-title"
        className="w-full max-w-3xl max-h-[90dvh] overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="public-scrc-title" className="text-lg font-bold text-gray-900">
              {tutorName} · SCRC 文件
            </h2>
            <p className="mt-1 text-sm text-gray-500">請自行核對文件內容及有效期。</p>
          </div>
          <button
            ref={closeButton}
            type="button"
            onClick={onClose}
            aria-label="關閉 SCRC 文件"
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-gray-600 hover:bg-gray-100"
          >
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
        <div className="mt-4" aria-live="polite">
          {!current.url && !current.error && (
            <p role="status" className="flex items-center gap-2 py-8 text-sm text-gray-600">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
              正在讀取文件…
            </p>
          )}
          {current.error && (
            <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {current.error}
            </p>
          )}
          {current.url && (
            <>
              {!isPdf && !imageFailed && (
                <img
                  src={current.url}
                  alt={`${tutorName} 提供的 SCRC 文件`}
                  referrerPolicy="no-referrer"
                  onError={() => setImageFailed(true)}
                  className="max-h-[60dvh] w-full rounded-xl border border-gray-200 bg-gray-50 object-contain"
                />
              )}
              {(isPdf || imageFailed) && (
                <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-600">
                  {isPdf ? '此文件為 PDF，請在新分頁開啟。' : '暫時無法顯示圖片預覽，可在新分頁開啟原件。'}
                </p>
              )}
              <a
                href={current.url}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                在新分頁開啟原件
              </a>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
