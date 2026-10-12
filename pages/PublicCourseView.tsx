import React, { useState, useEffect, useMemo } from 'react';
import { 
  BookOpen, 
  Calendar, 
  Clock, 
  CheckCircle2, 
  AlertTriangle, 
  Camera, 
  FileText, 
  Eye, 
  X, 
  Printer, 
  Copy, 
  Check, 
  Share2, 
  ExternalLink,
  MapPin,
  Users,
  Building2,
  RefreshCw,
  LogIn,
  Search,
  Filter,
  ShieldCheck,
  ShieldAlert
} from 'lucide-react';
import { supabase } from '../supabase';
import { APP_LOGO } from '../constants';
import { parseSubSessions, SubSessionsDisplay } from '../components/SubSessions';

interface SchoolCourse {
  id: string;
  course_name: string;
  target_school?: string;
  created_at?: string;
  notes?: string;
  school_contact_name?: string;
  school_contact_phone?: string;
}

interface SchoolCourseSession {
  id: string;
  course_id: string;
  course_name: string;
  session_date: string;
  start_time: string;
  end_time: string;
  base_duration: number;
  main_tutor_id?: string;
  assistant_tutor_id?: string;
  assistant_tutors_json?: string;
  is_checked_in?: boolean;
  check_in_time?: string;
  check_in_tutor_name?: string;
  progress_note?: string;
  progress_photos?: string[];
}

interface UserSummary {
  id: string;
  fullName?: string;
  username: string;
  role?: string;
  scrcUrl?: string;
}

interface PublicCourseViewProps {
  courseId: string;
  onGoToLogin?: () => void;
}

export const PublicCourseView: React.FC<PublicCourseViewProps> = ({ courseId, onGoToLogin }) => {
  const [loading, setLoading] = useState<boolean>(true);
  const [course, setCourse] = useState<SchoolCourse | null>(null);
  const [sessions, setSessions] = useState<SchoolCourseSession[]>([]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  // Filters & State
  const [startDate, setStartDate] = useState<string>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('start_date') || params.get('start') || params.get('startDate') || params.get('from') || '';
    } catch (e) {
      return '';
    }
  });
  const [endDate, setEndDate] = useState<string>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('end_date') || params.get('end') || params.get('endDate') || params.get('to') || '';
    } catch (e) {
      return '';
    }
  });
  const [filterOnlyWithContent, setFilterOnlyWithContent] = useState<boolean>(false);
  const [searchText, setSearchText] = useState<string>('');
  const [viewMode, setViewMode] = useState<'timeline' | 'gallery'>('timeline');
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
  const [scrcPreviewUser, setScrcPreviewUser] = useState<UserSummary | null>(null);

  // Load course details, sessions and tutor names
  const loadPublicCourseData = async () => {
    setLoading(true);
    try {
      // Fetch course
      const { data: dbCourse, error: cErr } = await supabase
        .from('school_courses')
        .select('*')
        .eq('id', courseId)
        .maybeSingle();

      if (cErr) console.warn('Fetch course error:', cErr);

      // Fetch sessions
      const { data: dbSessions, error: sErr } = await supabase
        .from('school_course_sessions')
        .select('*')
        .eq('course_id', courseId)
        .order('session_date', { ascending: true });

      if (sErr) console.warn('Fetch sessions error:', sErr);

      // Fetch users for tutor names and roles
      const { data: dbUsers } = await supabase
        .from('users')
        .select('id, full_name, username, role, scrc_url');

      if (dbCourse) {
        setCourse(dbCourse);
      } else {
        // Fallback check from localStorage if offline/demo
        try {
          const localCourses = JSON.parse(localStorage.getItem('ic_school_courses_v1') || '[]');
          const foundC = localCourses.find((c: any) => c.id === courseId);
          if (foundC) setCourse(foundC);
        } catch (e) {
          console.error(e);
        }
      }

      if (dbSessions && dbSessions.length > 0) {
        setSessions(dbSessions);
      } else {
        // Fallback check from localStorage
        try {
          const localSessions = JSON.parse(localStorage.getItem('ic_school_course_sessions_v1') || '[]');
          const foundS = localSessions.filter((s: any) => s.course_id === courseId);
          if (foundS.length > 0) setSessions(foundS);
        } catch (uErr) {
          console.error(uErr);
        }
      }

      if (dbUsers) {
        setUsers(dbUsers.map((u: any) => ({
          id: u.id,
          fullName: u.full_name,
          username: u.username,
          role: u.role,
          scrcUrl: u.scrc_url || u.scrcUrl
        })));
      }
    } catch (err) {
      console.error('Error loading public course view:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (courseId) {
      loadPublicCourseData();

      const channel = supabase.channel(`public-course-${courseId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'school_courses', filter: `id=eq.${courseId}` }, () => {
          loadPublicCourseData();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'school_course_sessions', filter: `course_id=eq.${courseId}` }, () => {
          loadPublicCourseData();
        })
        .subscribe();

      return () => {
        try {
          supabase.removeChannel(channel);
        } catch (e) {
          // ignore
        }
      };
    }
  }, [courseId]);

  // Copy shareable link
  const handleCopyShareLink = () => {
    const params = new URLSearchParams();
    params.set('public_course', courseId);
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    const url = `${window.location.origin}${window.location.pathname}?${params.toString()}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    }).catch(err => {
      console.error('Copy failed:', err);
    });
  };

  // Helper to parse assistant tutors JSON
  const getAssistantTutors = (s: SchoolCourseSession): Array<{ tutor_id: string; status: string }> => {
    if (s.assistant_tutors_json) {
      try {
        const parsed = JSON.parse(s.assistant_tutors_json);
        if (Array.isArray(parsed)) return parsed;
      } catch (e) {
        // fallback
      }
    }
    if (s.assistant_tutor_id && s.assistant_tutor_id !== 'none') {
      return [{ tutor_id: s.assistant_tutor_id, status: 'assigned' }];
    }
    return [];
  };

  // Helper to get user display name
  const getTutorDisplayName = (id?: string) => {
    if (!id || id === 'none' || id === 'vacant') return '未指派';
    const found = users.find(u => u.id === id);
    return found?.fullName || found?.username || id;
  };

  // Filtered Sessions
  const filteredSessions = useMemo(() => {
    return sessions.filter(s => {
      if (startDate && s.session_date < startDate) return false;
      if (endDate && s.session_date > endDate) return false;

      if (filterOnlyWithContent) {
        const subList = parseSubSessions(s.progress_note, s.progress_photos);
        const hasNote = subList.some(sub => sub.note && sub.note.trim().length > 0);
        const hasPhotos = s.progress_photos && s.progress_photos.length > 0;
        if (!hasNote && !hasPhotos) return false;
      }

      if (searchText.trim()) {
        const q = searchText.toLowerCase();
        const mainT = getTutorDisplayName(s.main_tutor_id).toLowerCase();
        const asstT = getAssistantTutors(s).map(a => getTutorDisplayName(a.tutor_id).toLowerCase()).join(' ');
        const subList = parseSubSessions(s.progress_note, s.progress_photos);
        const noteText = subList.map(sub => `${sub.title} ${sub.note}`).join(' ').toLowerCase();
        const dateStr = (s.session_date || '').toLowerCase();

        if (!mainT.includes(q) && !asstT.includes(q) && !noteText.includes(q) && !dateStr.includes(q)) {
          return false;
        }
      }

      return true;
    }).sort((a, b) => a.session_date.localeCompare(b.session_date));
  }, [sessions, startDate, endDate, filterOnlyWithContent, searchText, users]);

  // Statistics
  const stats = useMemo(() => {
    let checkedIn = 0;
    let withNotes = 0;
    let photoCount = 0;

    filteredSessions.forEach(s => {
      if (s.is_checked_in) checkedIn++;
      const subList = parseSubSessions(s.progress_note, s.progress_photos);
      if (subList.some(sub => sub.note && sub.note.trim().length > 0)) withNotes++;
      if (s.progress_photos && s.progress_photos.length > 0) {
        photoCount += s.progress_photos.length;
      }
    });

    return {
      total: filteredSessions.length,
      checkedIn,
      withNotes,
      photoCount
    };
  }, [filteredSessions]);

  // Gallery Photos
  const galleryPhotos = useMemo(() => {
    const list: Array<{
      photoUrl: string;
      sessionDate: string;
      startTime: string;
      endTime: string;
      mainTutorName: string;
      note?: string;
    }> = [];

    filteredSessions.forEach(s => {
      if (s.progress_photos && s.progress_photos.length > 0) {
        const mainTutorName = getTutorDisplayName(s.main_tutor_id);
        s.progress_photos.forEach(photoUrl => {
          list.push({
            photoUrl,
            sessionDate: s.session_date,
            startTime: s.start_time,
            endTime: s.end_time,
            mainTutorName,
            note: s.progress_note
          });
        });
      }
    });

    return list;
  }, [filteredSessions, users]);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-6 text-center">
        <div className="p-6 bg-white rounded-3xl shadow-xl border border-gray-100 flex flex-col items-center space-y-4 max-w-sm w-full">
          <img src={APP_LOGO} alt="Company Logo" className="h-10 w-auto object-contain" />
          <div className="w-10 h-10 border-4 border-indigo-600/20 border-t-indigo-600 rounded-full animate-spin" />
          <div>
            <h3 className="font-black text-gray-900 text-base">正在載入課程數據...</h3>
            <p className="text-xs text-gray-500 font-medium mt-1">學校負責人專用監察視窗</p>
          </div>
        </div>
      </div>
    );
  }

  if (!course && sessions.length === 0) {
    return (
      <div className="min-h-screen bg-gray-50 flex flex-col items-center justify-center p-6 text-center">
        <div className="p-8 bg-white rounded-3xl shadow-2xl border border-gray-100 max-w-md w-full space-y-4">
          <div className="p-3 bg-amber-50 text-amber-600 rounded-2xl w-fit mx-auto">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-black text-gray-900">未找到此到校課程</h2>
          <p className="text-xs text-gray-500 leading-relaxed font-medium">
            您存取的課程連結可能已失效、被修改，或該課程尚未發布。請聯繫機構負責人確認最新連結。
          </p>
          <div className="pt-2">
            <button
              onClick={() => {
                if (onGoToLogin) onGoToLogin();
                else window.location.href = window.location.pathname;
              }}
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black transition-all shadow-md"
            >
              返回系統主頁 / 導師登入
            </button>
          </div>
        </div>
      </div>
    );
  }

  const courseTitle = course?.course_name || (sessions.length > 0 ? sessions[0].course_name : '到校課程');
  const targetSchool = course?.target_school || '';

  return (
    <div className="min-h-screen bg-gray-50/70 text-gray-900 pb-16 font-sans">
      
      {/* Print Styles */}
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: white !important; }
          .print-card { border: 1px solid #e5e7eb !important; box-shadow: none !important; }
        }
      `}</style>

      {/* Top Banner Notice */}
      <div className="bg-indigo-600 text-white text-xs font-bold py-2.5 px-4 shadow-sm no-print">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="bg-white/20 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider">
              學校負責人專用
            </span>
            <span>到校課程教學進度與相片監察面板 (無需登入唯讀版)</span>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleCopyShareLink}
              className="flex items-center gap-1.5 px-3 py-1 bg-white/10 hover:bg-white/20 text-white rounded-lg text-xs font-black transition-all"
            >
              {copiedLink ? <Check className="w-3.5 h-3.5 text-green-300" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedLink ? '已複製連結' : '複製此專用連結'}</span>
            </button>
            <button
              onClick={() => {
                if (onGoToLogin) onGoToLogin();
                else window.location.href = window.location.pathname;
              }}
              className="flex items-center gap-1 px-3 py-1 bg-white text-indigo-700 hover:bg-gray-100 rounded-lg text-xs font-black transition-all shadow-2xs"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>導師登入</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Container */}
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        
        {/* Header Hero Card */}
        <div className="bg-white rounded-3xl border border-gray-150 p-6 sm:p-8 shadow-sm space-y-6 print-card">
          {/* Top Brand Logo Row */}
          <div className="flex items-center justify-between border-b border-gray-100 pb-4">
            <div className="flex items-center gap-3">
              <img 
                src={APP_LOGO} 
                alt="ICanCode Company Logo" 
                className="h-10 sm:h-12 w-auto object-contain" 
              />
              <div className="h-6 w-px bg-gray-200 hidden sm:block" />
              <span className="text-[11px] font-black text-indigo-700 bg-indigo-50 px-3 py-1 rounded-full border border-indigo-100/80">
                學校負責人監察專頁
              </span>
            </div>
            
            {/* Print & Share Actions */}
            <div className="flex items-center gap-2 no-print">
              <button
                onClick={() => window.print()}
                className="flex items-center gap-2 px-3.5 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-xl text-xs font-black transition-all"
              >
                <Printer className="w-4 h-4 text-gray-600" />
                <span>列印 / 存為 PDF</span>
              </button>
              <button
                onClick={loadPublicCourseData}
                className="p-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl transition-all"
                title="重新載入數據"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-gray-100 pb-6">
            <div className="space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="p-2 bg-indigo-50 text-indigo-600 rounded-2xl">
                  <BookOpen className="w-6 h-6" />
                </span>
                {targetSchool && (
                  <span className="bg-gray-100 text-gray-700 font-extrabold text-xs px-3 py-1 rounded-full flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5 text-gray-500" />
                    <span>{targetSchool}</span>
                  </span>
                )}
                <span className="bg-green-50 text-green-700 font-black text-xs px-3 py-1 rounded-full flex items-center gap-1 border border-green-200">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>實時同步更新中</span>
                </span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-black text-gray-900 tracking-tight">
                {courseTitle}
              </h1>
              <p className="text-xs text-gray-500 font-medium">
                以下為本機構導師於課堂後登記之教學進度筆記、簽到紀錄與活動照片
              </p>
            </div>
          </div>

          {(startDate || endDate) && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-amber-900 no-print">
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4 text-amber-600 shrink-0" />
                <span>已根據日期範圍過濾（已自動排除範圍外的課堂）：<b className="font-mono text-amber-950">{startDate || '全期開始'} 至 {endDate || '全期結束'}</b></span>
              </div>
              <button
                type="button"
                onClick={() => { setStartDate(''); setEndDate(''); }}
                className="px-2.5 py-1 bg-white hover:bg-amber-100 border border-amber-300 text-amber-800 rounded-lg text-[11px] font-black transition-all shadow-2xs"
              >
                解除日期過濾 (顯示全期課堂)
              </button>
            </div>
          )}

          {/* Quick Stats Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
            <div className="bg-indigo-50/50 border border-indigo-100 p-4 rounded-2xl space-y-1">
              <div className="text-[11px] font-extrabold text-indigo-600 uppercase tracking-wider">總課堂數</div>
              <div className="text-2xl font-black text-indigo-900">{stats.total} <span className="text-xs font-bold text-indigo-600">堂</span></div>
            </div>
            <div className="bg-green-50/50 border border-green-100 p-4 rounded-2xl space-y-1">
              <div className="text-[11px] font-extrabold text-green-600 uppercase tracking-wider">導師已簽到到校</div>
              <div className="text-2xl font-black text-green-900">{stats.checkedIn} <span className="text-xs font-bold text-green-600">堂</span></div>
            </div>
            <div className="bg-blue-50/50 border border-blue-100 p-4 rounded-2xl space-y-1">
              <div className="text-[11px] font-extrabold text-blue-600 uppercase tracking-wider">已記錄進度筆記</div>
              <div className="text-2xl font-black text-blue-900">{stats.withNotes} <span className="text-xs font-bold text-blue-600">堂</span></div>
            </div>
            <div className="bg-amber-50/50 border border-amber-100 p-4 rounded-2xl space-y-1">
              <div className="text-[11px] font-extrabold text-amber-600 uppercase tracking-wider">課堂相片總數</div>
              <div className="text-2xl font-black text-amber-900">{stats.photoCount} <span className="text-xs font-bold text-amber-600">張</span></div>
            </div>
          </div>
        </div>

        {/* Filter & View Switcher Bar */}
        <div className="bg-white rounded-2xl border border-gray-150 p-4 shadow-xs space-y-3 no-print">
          <div className="flex flex-wrap items-center justify-between gap-3">
            
            {/* Search Input */}
            <div className="flex items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative w-full">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="搜尋關鍵字 (導師 / 內容筆記 / 日期)..."
                  className="w-full bg-gray-50 border border-gray-200 rounded-xl pl-9 pr-3 py-2 text-xs font-bold text-gray-900 outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
                />
              </div>
            </div>

            {/* Date Range Picker */}
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="bg-gray-50 border border-gray-200 rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-800"
              />
              <span className="text-xs font-bold text-gray-400">至</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-gray-50 border border-gray-200 rounded-xl px-2.5 py-1.5 text-xs font-bold text-gray-800"
              />
              {(startDate || endDate) && (
                <button
                  onClick={() => { setStartDate(''); setEndDate(''); }}
                  className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100"
                  title="清除日期篩選"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* View Mode Toggle */}
            <div className="flex items-center gap-1 bg-gray-100 p-1 rounded-xl">
              <button
                onClick={() => setViewMode('timeline')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-black transition-all ${
                  viewMode === 'timeline'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>課堂時序明細</span>
              </button>
              <button
                onClick={() => setViewMode('gallery')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-black transition-all ${
                  viewMode === 'gallery'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                <Camera className="w-3.5 h-3.5" />
                <span>相片畫廊 ({galleryPhotos.length})</span>
              </button>
            </div>

          </div>

          <div className="flex items-center justify-between border-t border-gray-100 pt-2 text-xs">
            <label className="flex items-center gap-1.5 font-bold text-gray-600 cursor-pointer">
              <input
                type="checkbox"
                checked={filterOnlyWithContent}
                onChange={(e) => setFilterOnlyWithContent(e.target.checked)}
                className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>僅顯示有進度紀錄/課堂相片的課堂</span>
            </label>
            <span className="text-gray-400 font-medium">顯示 {filteredSessions.length} 堂課堂記錄</span>
          </div>
        </div>

        {/* Sessions Content */}
        {filteredSessions.length === 0 ? (
          <div className="bg-white rounded-3xl p-12 text-center border border-dashed border-gray-200 space-y-3">
            <Camera className="w-10 h-10 text-gray-300 mx-auto" />
            <h3 className="text-base font-black text-gray-700">於設定條件下未找到任何課堂紀錄</h3>
            <p className="text-xs text-gray-400 max-w-sm mx-auto">
              請嘗試調整日期範圍、清除關鍵字或關閉「僅顯示有紀錄」選領。
            </p>
          </div>
        ) : viewMode === 'timeline' ? (
          
          /* TIMELINE VIEW */
          <div className="space-y-4">
            {filteredSessions.map((s, idx) => {
              const mainTutorName = getTutorDisplayName(s.main_tutor_id);
              const asstTutors = getAssistantTutors(s);
              const photos = s.progress_photos || [];

              // If checked in by a Master / Admin account, do not display master account name
              const isMasterSign = (() => {
                if (!s.is_checked_in) return false;
                if (s.check_in_tutor_id) {
                  const u = users.find(user => user.id === s.check_in_tutor_id);
                  if (u && (u.role === 'master' || u.role === 'admin')) {
                    return true;
                  }
                }
                if (s.check_in_tutor_name) {
                  const nameLower = s.check_in_tutor_name.toLowerCase();
                  if (
                    nameLower.includes('master') ||
                    nameLower.includes('admin') ||
                    s.check_in_tutor_name.includes('管理員') ||
                    s.check_in_tutor_name.includes('系統')
                  ) {
                    return true;
                  }
                }
                return false;
              })();

              const signTutorNameDisplay = isMasterSign
                ? ''
                : (s.check_in_tutor_name || mainTutorName);

              return (
                <div 
                  key={s.id} 
                  className="bg-white border border-gray-150 rounded-3xl p-5 sm:p-6 shadow-xs hover:border-indigo-200 transition-all space-y-4 print-card"
                >
                  {/* Session Header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-3">
                    <div className="flex items-center gap-3">
                      <span className="bg-indigo-600 text-white font-black text-xs px-3 py-1 rounded-xl shadow-xs">
                        第 {idx + 1} 堂
                      </span>
                      <div className="font-black text-gray-900 text-base">
                        📅 {s.session_date}
                      </div>
                      <div className="text-xs font-mono font-bold text-gray-500 bg-gray-100 px-2.5 py-1 rounded-lg">
                        ⏰ {s.start_time} - {s.end_time} ({s.base_duration}h)
                      </div>
                    </div>

                    {/* Check In Status */}
                    <div>
                      {s.is_checked_in ? (
                        <span className="inline-flex items-center gap-1.5 bg-green-50 text-green-700 text-xs font-black px-3 py-1 rounded-full border border-green-200">
                          <CheckCircle2 className="w-4 h-4 text-green-600" />
                          <span>導師已簽到到校{signTutorNameDisplay ? ` (${signTutorNameDisplay})` : ''}</span>
                          {s.check_in_time && (
                            <span className="text-[10px] text-green-600/80 font-normal">({s.check_in_time})</span>
                          )}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 bg-amber-50 text-amber-700 text-xs font-bold px-3 py-1 rounded-full border border-amber-200">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                          <span>待導師打卡簽到</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Tutors Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-gray-50/70 p-3.5 rounded-2xl border border-gray-100 text-xs">
                    <div>
                      <div className="text-[10px] text-gray-400 font-extrabold uppercase tracking-wider mb-0.5">
                        👨‍🏫 主教導師
                      </div>
                      <div className="flex items-center gap-2 flex-wrap font-black text-gray-900 text-xs">
                        <span>{mainTutorName}</span>
                        {(() => {
                          const mainTutorObj = users.find(u => u.id === s.main_tutor_id);
                          if (!mainTutorObj || mainTutorObj.role === 'master' || mainTutorObj.role === 'admin') return null;
                          return (
                            <button
                              type="button"
                              onClick={() => setScrcPreviewUser(mainTutorObj)}
                              className={`inline-flex items-center gap-1 text-[10px] font-extrabold px-2 py-0.5 rounded-md border transition-colors ${
                                mainTutorObj.scrcUrl
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                  : 'bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100'
                              }`}
                              title="點擊檢視導師 SCRC 查核證明"
                            >
                              <ShieldCheck className="w-3 h-3 text-emerald-600" />
                              <span>{mainTutorObj.scrcUrl ? 'SCRC 已核實' : 'SCRC 未上傳'}</span>
                            </button>
                          );
                        })()}
                      </div>
                    </div>

                    <div>
                      <div className="text-[10px] text-gray-400 font-extrabold uppercase tracking-wider mb-0.5">
                        🤝 助教人員
                      </div>
                      <div className="font-bold text-gray-800 text-xs">
                        {asstTutors.length === 0 ? (
                          <span className="text-gray-400 font-medium italic">此課堂無需助教</span>
                        ) : (
                          asstTutors.map((asst, aIdx) => {
                            const asstUser = users.find(u => u.id === asst.tutor_id);
                            return (
                              <span key={aIdx} className="inline-flex items-center gap-1.5 mr-2 mb-1 bg-white px-2 py-1 rounded-lg border border-gray-200 text-[11px]">
                                <span>#{aIdx + 1}: <b>{getTutorDisplayName(asst.tutor_id)}</b></span>
                                {asstUser && asstUser.role !== 'master' && asstUser.role !== 'admin' && (
                                  <button
                                    type="button"
                                    onClick={() => setScrcPreviewUser(asstUser)}
                                    className={`inline-flex items-center gap-0.5 text-[9px] font-extrabold px-1.5 py-0.5 rounded border transition-colors ${
                                      asstUser.scrcUrl
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                        : 'bg-amber-50 text-amber-700 border-amber-200'
                                    }`}
                                    title="點擊檢視 SCRC 查核證明"
                                  >
                                    <ShieldCheck className="w-2.5 h-2.5 text-emerald-600" />
                                    <span>{asstUser.scrcUrl ? 'SCRC已核實' : 'SCRC未傳'}</span>
                                  </button>
                                )}
                              </span>
                            );
                          })
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Teaching Progress Note & Photos */}
                  <div className="space-y-1.5">
                    <div className="text-xs font-black text-gray-800 flex items-center gap-1.5 mb-1">
                      <FileText className="w-4 h-4 text-indigo-600" />
                      <span>課堂教學進度與照片紀錄：</span>
                    </div>
                    <SubSessionsDisplay 
                      progressNote={s.progress_note} 
                      progressPhotos={s.progress_photos} 
                      onPreviewPhoto={setPreviewPhotoUrl} 
                    />
                  </div>

                </div>
              );
            })}
          </div>

        ) : (

          /* GALLERY VIEW */
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {galleryPhotos.map((item, gIdx) => (
              <div
                key={gIdx}
                onClick={() => setPreviewPhotoUrl(item.photoUrl)}
                className="group bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-2xs hover:shadow-md hover:border-indigo-500 transition-all cursor-pointer flex flex-col print-card"
              >
                <div className="relative aspect-4/3 overflow-hidden bg-gray-100">
                  <img
                    src={item.photoUrl}
                    alt="Class photo"
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                  <div className="absolute top-2 left-2 bg-black/60 backdrop-blur-xs text-white text-[10px] font-black px-2 py-0.5 rounded-md">
                    {item.sessionDate}
                  </div>
                  <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white no-print">
                    <Eye className="w-6 h-6 drop-shadow-md" />
                  </div>
                </div>
                <div className="p-3 text-xs space-y-1 bg-white flex-1 flex flex-col justify-between">
                  <div className="font-bold text-gray-800 line-clamp-1">
                    👨‍🏫 {item.mainTutorName}
                  </div>
                  {item.note && (
                    <p className="text-gray-500 text-[11px] line-clamp-2 italic">
                      "{item.note}"
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>

        )}

        {/* Footer info */}
        <div className="pt-8 border-t border-gray-200 text-center space-y-2 no-print text-xs text-gray-400">
          <p className="font-bold text-gray-500">
            到校課程教學進度與相片監察系統 • 版權所有
          </p>
          <p>
            數據每當導師於課堂打卡簽到或更新進度筆記時即時同步。
          </p>
        </div>

      </div>

      {/* PHOTO LIGHTBOX POPUP */}
      {previewPhotoUrl && (
        <div 
          className="fixed inset-0 z-[100] bg-black/90 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setPreviewPhotoUrl(null)}
        >
          <div className="relative max-w-5xl max-h-[90vh] flex flex-col items-center">
            <button
              onClick={() => setPreviewPhotoUrl(null)}
              className="absolute -top-12 right-0 p-2 text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full transition-all"
            >
              <X className="w-6 h-6" />
            </button>
            <img
              src={previewPhotoUrl}
              alt="Class Photo Enlarged"
              className="max-w-full max-h-[82vh] object-contain rounded-xl shadow-2xl border border-white/10"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}

      {/* SCRC PREVIEW LIGHTBOX */}
      {scrcPreviewUser && (
        <div 
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in"
          onClick={() => setScrcPreviewUser(null)}
        >
          <div 
            className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-gray-100 space-y-5 relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setScrcPreviewUser(null)}
              className="absolute top-4 right-4 p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 transition-all"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 border-b border-gray-100 pb-4">
              <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-100">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h3 className="font-black text-lg text-gray-900">導師 SCRC 性罪行紀錄證明</h3>
                <p className="text-xs text-gray-500 font-bold mt-0.5">
                  導師：{scrcPreviewUser.fullName || scrcPreviewUser.username}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              {scrcPreviewUser.scrcUrl ? (
                <div className="space-y-3">
                  <div className="relative rounded-2xl overflow-hidden border-2 border-emerald-200 bg-gray-900/5">
                    <img 
                      src={scrcPreviewUser.scrcUrl} 
                      alt="SCRC Document" 
                      className="w-full max-h-80 object-contain mx-auto bg-black/5" 
                    />
                    <a
                      href={scrcPreviewUser.scrcUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="absolute top-3 right-3 bg-black/70 hover:bg-black text-white p-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 backdrop-blur-md transition-all shadow-lg"
                    >
                      <ExternalLink className="w-4 h-4" />
                      <span>開啟高解析度原圖</span>
                    </a>
                  </div>
                  <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-emerald-700 text-xs font-bold">
                    <Check className="w-4 h-4 text-emerald-600" />
                    <span>該導師已向學校/機構提供有效 SCRC 性罪行紀錄查核證明</span>
                  </div>
                </div>
              ) : (
                <div className="p-8 border-2 border-dashed border-gray-200 rounded-2xl text-center bg-gray-50/50 space-y-2">
                  <ShieldAlert className="w-10 h-10 text-amber-500 mx-auto opacity-80" />
                  <p className="text-sm font-black text-gray-800">本導師尚未上傳 SCRC 性罪行紀錄證明</p>
                  <p className="text-xs text-gray-400">導師可於登入後點擊個人姓名進行上傳。</p>
                </div>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setScrcPreviewUser(null)}
                className="px-6 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-black rounded-xl text-xs transition-all"
              >
                關閉預覽
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

export default PublicCourseView;
