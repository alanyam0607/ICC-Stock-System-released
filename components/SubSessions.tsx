import React from 'react';
import { Camera, FileText } from 'lucide-react';

export interface SubSessionBlock {
  id: string;
  title: string;
  note: string;
  photos: string[];
}

/**
 * Parses progress_note and progress_photos into structured SubSessionBlock[].
 * Backward compatible with legacy plain text progress_note string.
 */
export const parseSubSessions = (
  progressNote?: string,
  progressPhotos?: string[]
): SubSessionBlock[] => {
  if (!progressNote || !progressNote.trim()) {
    return [
      {
        id: 'sub_1',
        title: 'Session 1',
        note: '',
        photos: progressPhotos || []
      }
    ];
  }

  try {
    const parsed = JSON.parse(progressNote);
    if (
      parsed &&
      parsed.version === 'multi_session_v1' &&
      Array.isArray(parsed.sessions) &&
      parsed.sessions.length > 0
    ) {
      return parsed.sessions.map((s: any, idx: number) => ({
        id: s.id || `sub_${idx + 1}`,
        title: s.title || `Session ${idx + 1}`,
        note: s.note || '',
        photos: Array.isArray(s.photos) ? s.photos : []
      }));
    }
  } catch (e) {
    // Plain text format
  }

  return [
    {
      id: 'sub_1',
      title: 'Session 1',
      note: progressNote,
      photos: progressPhotos || []
    }
  ];
};

/**
 * Renders read-only sub-sessions in timeline/history view cleanly.
 */
export const SubSessionsDisplay: React.FC<{
  progressNote?: string;
  progressPhotos?: string[];
  onPreviewPhoto?: (url: string) => void;
}> = ({ progressNote, progressPhotos, onPreviewPhoto }) => {
  const subSessions = parseSubSessions(progressNote, progressPhotos);

  const hasAnyNoteOrPhoto = subSessions.some(
    s => (s.note && s.note.trim().length > 0) || (s.photos && s.photos.length > 0)
  );

  if (!hasAnyNoteOrPhoto) {
    return (
      <div className="p-2.5 bg-gray-50 dark:bg-dark-bg/20 border border-dashed border-gray-200 dark:border-dark-border rounded-xl text-xs text-gray-400 italic">
        導師暫未填寫本堂教學進度內容。
      </div>
    );
  }

  // Single session with standard Session 1 title
  if (
    subSessions.length === 1 &&
    (subSessions[0].title === 'Session 1' || !subSessions[0].title.trim())
  ) {
    const single = subSessions[0];
    return (
      <div className="space-y-2">
        {single.note && single.note.trim().length > 0 && (
          <div className="p-3 bg-indigo-50/20 dark:bg-dark-bg border border-indigo-100 dark:border-dark-border rounded-xl text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap font-medium leading-relaxed">
            {single.note}
          </div>
        )}
        {single.photos && single.photos.length > 0 && (
          <div className="space-y-1.5 pt-1">
            <div className="text-[11px] font-black text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
              <Camera className="w-3.5 h-3.5 text-amber-600" />
              <span>課堂照片 ({single.photos.length} 張)：</span>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {single.photos.map((img, i) => (
                <img
                  key={`single-photo-${i}-${img.slice(-10)}`}
                  src={img}
                  alt={`Class photo ${i + 1}`}
                  onClick={() => onPreviewPhoto && onPreviewPhoto(img)}
                  className="w-16 h-16 object-cover rounded-xl border border-gray-200 dark:border-dark-border cursor-pointer hover:opacity-80 transition-opacity shrink-0"
                />
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Multi-session layout
  return (
    <div className="space-y-3">
      {subSessions.map((sub, idx) => (
        <div
          key={`sub-session-${sub.id || idx}-${idx}`}
          className="p-3.5 bg-white dark:bg-dark-card border border-indigo-100 dark:border-dark-border rounded-2xl shadow-2xs space-y-2"
        >
          <div className="flex items-center justify-between border-b border-gray-100 dark:border-dark-border/60 pb-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-black border border-indigo-200 dark:border-indigo-800">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-600"></span>
              {sub.title || `Session ${idx + 1}`}
            </span>
            {sub.photos && sub.photos.length > 0 && (
              <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                <Camera className="w-3 h-3" />
                {sub.photos.length} 張相片
              </span>
            )}
          </div>

          {sub.note && sub.note.trim().length > 0 ? (
            <div className="text-xs text-gray-800 dark:text-gray-200 whitespace-pre-wrap font-medium leading-relaxed px-0.5">
              {sub.note}
            </div>
          ) : (
            <div className="text-[11px] text-gray-400 italic">未填寫此 Session 進度備註</div>
          )}

          {sub.photos && sub.photos.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pt-1">
              {sub.photos.map((img, i) => (
                <img
                  key={`sub-photo-${sub.id || idx}-${i}-${img.slice(-10)}`}
                  src={img}
                  alt={`Session photo ${i + 1}`}
                  onClick={() => onPreviewPhoto && onPreviewPhoto(img)}
                  className="w-16 h-16 object-cover rounded-xl border border-gray-200 dark:border-dark-border cursor-pointer hover:scale-105 transition-transform shrink-0"
                />
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
};
