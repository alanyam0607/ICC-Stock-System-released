import React, { useState, useEffect, useMemo } from 'react';
import { 
  BookOpen, 
  Video, 
  GraduationCap, 
  Plus, 
  Trash2, 
  Edit, 
  CheckCircle, 
  X, 
  Clock, 
  AlertCircle, 
  Save, 
  Award,
  ChevronRight,
  User,
  ExternalLink,
  ChevronLeft,
  FileText,
  Image as ImageIcon
} from 'lucide-react';
import { User as UserType, UserRole, TutorTrainingModule, TrainingQuestion, TrainingSubmission } from '../types';
import { supabase, handleSupabaseError, getNowTimestamp, fetchAllSupabaseRows } from '../supabase';

const UploadCcImage: React.FC<{
  src: string;
  alt: string;
  className?: string;
}> = ({ src, alt, className }) => {
  const isUploadCc = src && (src.includes('upload.cc') || src.includes('cc/i/'));

  if (!isUploadCc) {
    return <img src={src} alt={alt} className={className} referrerPolicy="no-referrer" />;
  }

  // Define an isolated document inside standard blank srcDoc to guarantee zero referer leakage across Safari/iOS and nested iframes
  const srcDoc = `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="referrer" content="no-referrer">
        <style>
          * {
            box-sizing: border-box;
          }
          html, body {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            overflow: hidden;
            background: transparent;
            display: flex;
            justify-content: center;
            align-items: center;
          }
          img {
            max-width: 100%;
            max-height: 100%;
            object-fit: contain;
            border-radius: 8px;
            display: block;
          }
        </style>
      </head>
      <body>
        <img src="${src}" alt="${alt.replace(/"/g, '&quot;')}" referrerpolicy="no-referrer" />
      </body>
    </html>
  `;

  return (
    <div className="relative w-full overflow-hidden">
      <iframe
        srcDoc={srcDoc}
        title={alt || "Image Sandbox"}
        scrolling="no"
        className={`w-full bg-transparent border-0 overflow-hidden ${className || 'h-[300px]'}`}
        style={{ colorScheme: 'auto' }}
      />
      <span className="mt-1 text-[9px] text-gray-400 dark:text-gray-500 block text-right flex items-center justify-end gap-1.5 px-1 font-semibold leading-none">
        <span>此圖儲存在外部託管。若無法載入：</span>
        <a
          href={src}
          target="_blank"
          rel="noreferrer noopener"
          className="text-brand-blue hover:underline cursor-pointer flex items-center gap-0.5"
        >
          點此直達連結 ↗
        </a>
      </span>
    </div>
  );
};

interface TutorTrainingProps {
  user: UserType;
  users: UserType[];
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches?: any[];
}

export const TutorTraining: React.FC<TutorTrainingProps> = ({ user, users, notify, showModal, branches = [] }) => {
  const [modules, setModules] = useState<TutorTrainingModule[]>([]);
  const [questions, setQuestions] = useState<TrainingQuestion[]>([]);
  const [submissions, setSubmissions] = useState<TrainingSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<'courses' | 'management' | 'grading' | 'progress'>('courses');
  const [selectedProfileUser, setSelectedProfileUser] = useState<UserType | null>(null);
  const isMaster = user.role === UserRole.MASTER;
  const canManage = isMaster || user.role === UserRole.ADMIN;

  const [progressSearch, setProgressSearch] = useState('');
  const [progressBranchFilter, setProgressBranchFilter] = useState('');
  const [progressRoleFilter, setProgressRoleFilter] = useState('');

  const filteredProgressUsers = useMemo(() => {
    return users.filter(u => {
      if (u.role === UserRole.TERMINAL) return false;
      const uName = (u.fullName || u.username || '').toLowerCase();
      if (progressSearch && !uName.includes(progressSearch.toLowerCase())) return false;
      
      // Branch-level access scoping
      if (!isMaster) {
        if (u.branchId !== user.branchId) return false;
      } else {
        if (progressBranchFilter && u.branchId !== progressBranchFilter) return false;
      }

      if (progressRoleFilter && u.role !== progressRoleFilter) return false;
      return true;
    });
  }, [users, progressSearch, progressBranchFilter, progressRoleFilter, isMaster, user.branchId]);

  const pendingGradingCount = useMemo(() => {
    return submissions.filter(s => {
      if (s.status !== 'pending_review') return false;
      const u = users.find(usr => usr.id === s.userId);
      if (!u) return false;
      if (!isMaster && u.branchId !== user.branchId) return false;
      return true;
    }).length;
  }, [submissions, users, isMaster, user.branchId]);

  // Helpers to pack/unpack metadata from the description column
  const parseDescriptionPayload = (rawDesc: string | null | undefined) => {
    if (!rawDesc) {
      return { text: '', allowedRoles: [] as string[], allowedBranches: [] as string[] };
    }
    const trimmed = rawDesc.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          return {
            text: typeof parsed.text === 'string' ? parsed.text : '',
            allowedRoles: Array.isArray(parsed.allowedRoles) ? parsed.allowedRoles : [] as string[],
            allowedBranches: Array.isArray(parsed.allowedBranches) ? parsed.allowedBranches : [] as string[]
          };
        }
      } catch (e) {
        // fallback to plain text
      }
    }
    return {
      text: rawDesc,
      allowedRoles: [] as string[],
      allowedBranches: [] as string[]
    };
  };

  const serializeDescriptionPayload = (text: string, allowedRoles: string[], allowedBranches: string[]) => {
    return JSON.stringify({
      text: text.trim(),
      allowedRoles: allowedRoles || [],
      allowedBranches: allowedBranches || []
    });
  };

  const getUserStats = (userId: string, userRole: string, userBranchId: string) => {
    // Determine which modules are allowed for this user
    const allowed = modules.filter(m => {
      // Masters and Admins see everything
      if (userRole === UserRole.MASTER || userRole === UserRole.ADMIN) {
        return true;
      }
      
      // Check role restriction
      if (m.allowedRoles && m.allowedRoles.length > 0) {
        if (!m.allowedRoles.includes(userRole)) return false;
      }
      
      // Check branch restriction
      if (m.allowedBranches && m.allowedBranches.length > 0) {
        if (!m.allowedBranches.includes(userBranchId)) return false;
      }
      
      return true;
    });

    const userSubs = submissions.filter(s => s.userId === userId);
    
    // Check which of the allowed modules have a submission
    const details = allowed.map(m => {
      const subsForMod = userSubs.filter(s => s.moduleId === m.id);
      // Sort submission by date, newest first
      const newestSub = subsForMod.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0] || null;
      return {
        module: m,
        hasSubmission: !!newestSub,
        submission: newestSub
      };
    });

    const completedCount = details.filter(d => d.hasSubmission).length;
    const totalCount = allowed.length;
    const percentage = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

    return {
      totalCount,
      completedCount,
      percentage,
      details
    };
  };

  // Currently opened training module for taking test / learning
  const [selectedModule, setSelectedModule] = useState<TutorTrainingModule | null>(null);
  const [activeVideoIndex, setActiveVideoIndex] = useState(0);
  
  // Current trainee answers (for taking the test)
  const [traineeAnswers, setTraineeAnswers] = useState<Record<string, string>>({});
  
  // Checked answers flags for trainee self-checking (real-time feedback)
  const [checkedAnswers, setCheckedAnswers] = useState<Record<string, { clicked: boolean, isCorrect: boolean }>>({});
  
  // Form dialog states for creating/editing helper
  const [isModuleModalOpen, setIsModuleModalOpen] = useState(false);
  const [editingModule, setEditingModule] = useState<TutorTrainingModule | null>(null);
  const [moduleForm, setModuleForm] = useState({ 
    title: '', 
    videoUrl: '', 
    description: '',
    allowedRoles: [] as string[],
    allowedBranches: [] as string[]
  });

  const [isQuestionModalOpen, setIsQuestionModalOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<TrainingQuestion | null>(null);
  const [questionModuleId, setQuestionModuleId] = useState('');
  const [questionForm, setQuestionForm] = useState({
    type: 'mc' as 'mc' | 'fill' | 'matching' | 'short',
    questionText: '',
    imageUrl: '',
    choicesText: '', // for MC: comma-separated or multi-line
    fillAnswersText: '', // for Fill: correct answer text
    matchingText: '', // for Matching: Left1:Right1, Left2:Right2
    shortAnswerRubric: '', // for Short answer instruction
    requiresManualGrading: false,
  });

  // ImgBB Upload States
  const [isUploadingImg, setIsUploadingImg] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');

  const handleImgBBUpload = async (file: File) => {
    if (!file) return;
    
    // Check if file is an image
    if (!file.type.startsWith('image/')) {
      notify("請上傳有效的圖片檔案", "error");
      return;
    }

    const apiKey = import.meta.env.VITE_IMGBB_API_KEY;
    if (!apiKey) {
      notify("系統尚未設定 ImgBB API Key（請在環境變數或後台 Settings 中配置 VITE_IMGBB_API_KEY）", "error");
      return;
    }

    setIsUploadingImg(true);
    setUploadProgress('讀取中...');

    try {
      const formData = new FormData();
      formData.append('image', file);

      setUploadProgress('傳送至 ImgBB...');
      
      const response = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`上傳失敗: ${response.statusText}`);
      }

      const resJson = await response.json();
      if (resJson && resJson.success && resJson.data && resJson.data.url) {
        const uploadedUrl = resJson.data.url;
        setQuestionForm(prev => ({ ...prev, imageUrl: uploadedUrl }));
        notify("圖片上傳 ImgBB 成功！", "success");
      } else {
        throw new Error(resJson?.error?.message || "無法解析 ImgBB 伺服器回應");
      }
    } catch (err: any) {
      console.error(err);
      notify(`圖片上傳失敗: ${err.message || err}`, "error");
    } finally {
      setIsUploadingImg(false);
      setUploadProgress('');
    }
  };

  // Grading states for Masters
  const [gradingSubmission, setGradingSubmission] = useState<TrainingSubmission | null>(null);
  const [manualGrades, setManualGrades] = useState<Record<string, number>>({}); // questionId -> score
  const [gradingComment, setGradingComment] = useState('');

  const handleSelectModule = (m: TutorTrainingModule) => {
    setSelectedModule(m);
    setActiveVideoIndex(0);
    
    // Preload previous answers if there was a submission
    const userSubs = submissions.filter(s => s.userId === user.id && s.moduleId === m.id);
    const newest = userSubs.sort((a,b) => b.submittedAt.localeCompare(a.submittedAt))[0];
    if (newest) {
      try {
        const parsed = JSON.parse(newest.answers || '{}');
        setTraineeAnswers(parsed);
      } catch {
        setTraineeAnswers({});
      }
    } else {
      setTraineeAnswers({});
    }
  };

  // Sync / Fetch initial values and Realtime
  useEffect(() => {
    fetchData(true);

    const handleUpdate = () => {
      fetchData(false);
    };

    window.addEventListener('tutor-training-updated', handleUpdate);

    const channel = supabase.channel('tutor_training_live_sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tutor_training_modules' }, () => {
        fetchData(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tutor_training_questions' }, () => {
        fetchData(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tutor_training_submissions' }, () => {
        fetchData(false);
      })
      .subscribe();

    return () => {
      window.removeEventListener('tutor-training-updated', handleUpdate);
      try {
        supabase.removeChannel(channel);
      } catch (e) {
        console.warn('Error removing tutor training channel', e);
      }
    };
  }, []);

  const fetchData = async (showLoading = true) => {
    if (showLoading) setLoading(true);
    try {
      // 1. Fetch modules, questions, submissions via fetchAllSupabaseRows
      const [modRes, qRes, subRes] = await Promise.all([
        fetchAllSupabaseRows('tutor_training_modules'),
        fetchAllSupabaseRows('tutor_training_questions'),
        fetchAllSupabaseRows('tutor_training_submissions')
      ]);

      const modData = modRes.data;
      const qData = qRes.data;
      const subData = subRes.data;

      if (modRes.error) throw modRes.error;
      if (qRes.error) throw qRes.error;
      if (subRes.error) throw subRes.error;

      // Normalize modules
      if (modData) {
        setModules(modData.map((m: any) => {
          const parsed = parseDescriptionPayload(m.description);
          return {
            id: m.id,
            title: m.title,
            videoUrl: m.video_url,
            description: parsed.text,
            createdAt: m.created_at,
            createdBy: m.created_by,
            allowedRoles: parsed.allowedRoles,
            allowedBranches: parsed.allowedBranches
          };
        }));
      }

      // Normalize questions
      if (qData) {
        setQuestions(qData.map((q: any) => {
          let reqManual = q.type === 'short';
          let finalOptions = q.options;
          if (q.options) {
            try {
              const parsed = JSON.parse(q.options);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'choices' in parsed) {
                finalOptions = parsed.choices ? JSON.stringify(parsed.choices) : null;
                if (parsed.requiresManualGrading !== undefined) {
                  reqManual = parsed.requiresManualGrading;
                }
              }
            } catch (e) {
              // Standard fallback
            }
          }
          return {
            id: q.id,
            moduleId: q.module_id,
            type: q.type,
            questionText: q.question_text,
            imageUrl: q.image_url,
            options: finalOptions,
            correctAnswer: q.correct_answer,
            sortOrder: q.sort_order,
            requiresManualGrading: reqManual
          };
        }));
      }

      // Normalize submissions
      if (subData) {
        setSubmissions(subData.map((s: any) => ({
          id: s.id,
          userId: s.user_id,
          moduleId: s.module_id,
          status: s.status,
          answers: s.answers,
          score: s.score,
          submittedAt: s.submitted_at,
          notes: s.notes
        })));
      }

    } catch (err: any) {
      console.warn("Could not sync with Supabase tables, using mockup/fallback store", err);
      // Fallback localstorage
      const localMods = localStorage.getItem('icancode_train_modules');
      const localQs = localStorage.getItem('icancode_train_qs');
      const localSubs = localStorage.getItem('icancode_train_subs');
      if (localMods) {
        const rawLocalMods = JSON.parse(localMods);
        if (Array.isArray(rawLocalMods)) {
          setModules(rawLocalMods.map((m: any) => {
            const parsed = parseDescriptionPayload(m.description);
            return {
              ...m,
              description: parsed.text,
              allowedRoles: m.allowedRoles || parsed.allowedRoles,
              allowedBranches: m.allowedBranches || parsed.allowedBranches
            };
          }));
        }
      }
      if (localQs) setQuestions(JSON.parse(localQs));
      if (localSubs) setSubmissions(JSON.parse(localSubs));
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  const syncToLocalStorage = (newMods: TutorTrainingModule[], newQs: TrainingQuestion[], newSubs: TrainingSubmission[]) => {
    localStorage.setItem('icancode_train_modules', JSON.stringify(newMods));
    localStorage.setItem('icancode_train_qs', JSON.stringify(newQs));
    localStorage.setItem('icancode_train_subs', JSON.stringify(newSubs));
  };

  // Helper parser for matching pairs
  const parseMatchingText = (text: string) => {
    try {
      const items = text.split('\n').filter(Boolean);
      const pairs: Record<string, string> = {};
      items.forEach(line => {
        const parts = line.split(':');
        if (parts.length >= 2) {
          pairs[parts[0].trim()] = parts.slice(1).join(':').trim();
        }
      });
      return pairs;
    } catch {
      return {};
    }
  };

  // Create or Update Module
  const handleSaveModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;

    const serializedDesc = serializeDescriptionPayload(
      moduleForm.description,
      moduleForm.allowedRoles,
      moduleForm.allowedBranches
    );

    const moduleData = {
      title: moduleForm.title.trim(),
      video_url: moduleForm.videoUrl.trim(),
      description: serializedDesc,
      created_by: user.fullName || user.username,
      created_at: editingModule ? editingModule.createdAt : getNowTimestamp(),
    };

    if (!moduleData.title) {
      notify('請填寫模組名稱', 'error');
      return;
    }

    try {
      let nextModulesOutput = [...modules];
      if (editingModule) {
        // Update
        const { error } = await supabase
          .from('tutor_training_modules')
          .update(moduleData)
          .eq('id', editingModule.id);
        if (error) throw error;

        nextModulesOutput = modules.map(m => m.id === editingModule.id ? { 
          ...m, 
          title: moduleData.title,
          videoUrl: moduleData.video_url,
          description: moduleForm.description.trim(),
          allowedRoles: moduleForm.allowedRoles,
          allowedBranches: moduleForm.allowedBranches
        } : m);
        notify(`已更新培訓模組 "${moduleData.title}"!`, 'success');
      } else {
        // Create new
        const newId = `mod-${Date.now()}`;
        const { error } = await supabase
          .from('tutor_training_modules')
          .insert([{ id: newId, ...moduleData }]);
        if (error) throw error;

        nextModulesOutput.push({
          id: newId,
          title: moduleData.title,
          videoUrl: moduleData.video_url,
          description: moduleForm.description.trim(),
          createdAt: moduleData.created_at,
          createdBy: moduleData.created_by,
          allowedRoles: moduleForm.allowedRoles,
          allowedBranches: moduleForm.allowedBranches
        });
        notify(`已成功新增培訓模組 "${moduleData.title}"!`, 'success');
      }

      setModules(nextModulesOutput);
      syncToLocalStorage(nextModulesOutput, questions, submissions);
      setIsModuleModalOpen(false);
      setEditingModule(null);
      setModuleForm({ title: '', videoUrl: '', description: '', allowedRoles: [], allowedBranches: [] });
    } catch (err: any) {
      handleSupabaseError(err, notify);
    }
  };

  const handleEditModuleClick = (m: TutorTrainingModule) => {
    setEditingModule(m);
    setModuleForm({
      title: m.title,
      videoUrl: m.videoUrl || '',
      description: m.description || '',
      allowedRoles: m.allowedRoles || [],
      allowedBranches: m.allowedBranches || []
    });
    setIsModuleModalOpen(true);
  };

  const handleDeleteModule = async (mId: string, title: string) => {
    if (!canManage) return;
    
    showModal({
      title: '刪除培訓模組',
      message: `確定要完全刪除培訓模組 "${title}" 嗎？此操作將會刪除該模組底下的所有題目與測驗紀錄，且無法復原！`,
      confirmLabel: '確認刪除',
      confirmColor: 'red',
      onConfirm: async () => {
        try {
          // Delete questions
          await supabase.from('tutor_training_questions').delete().eq('module_id', mId);
          // Delete submissions
          await supabase.from('tutor_training_submissions').delete().eq('module_id', mId);
          // Delete module
          const { error } = await supabase.from('tutor_training_modules').delete().eq('id', mId);
          if (error) throw error;

          const updatedMods = modules.filter(m => m.id !== mId);
          const updatedQs = questions.filter(q => q.moduleId !== mId);
          const updatedSubs = submissions.filter(s => s.moduleId !== mId);

          setModules(updatedMods);
          setQuestions(updatedQs);
          setSubmissions(updatedSubs);
          syncToLocalStorage(updatedMods, updatedQs, updatedSubs);

          notify(`成功刪除培訓模組 "${title}"`, 'success');
        } catch (err: any) {
          handleSupabaseError(err, notify);
        }
      }
    });
  };

  // Create or Update Question
  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;

    if (!questionForm.questionText.trim()) {
      notify('請填寫題目描述', 'error');
      return;
    }

    let parsedOptions = '';
    let parsedCorrect = '';

    if (questionForm.type === 'mc') {
      const choices = questionForm.choicesText.split('\n').map(c => c.trim()).filter(Boolean);
      if (choices.length < 2) {
        notify('單選題至少需要 2 個以上選項', 'error');
        return;
      }
      parsedOptions = JSON.stringify(choices);
      parsedCorrect = questionForm.fillAnswersText.trim();
    } else if (questionForm.type === 'fill') {
      parsedCorrect = questionForm.fillAnswersText.trim();
    } else if (questionForm.type === 'matching') {
      const pairs = parseMatchingText(questionForm.matchingText);
      if (Object.keys(pairs).length < 2) {
        notify('配對題需要至少兩對以上 Left:Right 組合', 'error');
        return;
      }
      parsedOptions = JSON.stringify(Object.keys(pairs)); // Left terms
      parsedCorrect = JSON.stringify(pairs); // Map of left -> right terms
    } else if (questionForm.type === 'short') {
      parsedCorrect = questionForm.shortAnswerRubric.trim();
    }

    const reqManual = questionForm.requiresManualGrading || questionForm.type === 'short';
    const finalOptionsPayload = JSON.stringify({
      choices: parsedOptions ? JSON.parse(parsedOptions) : null,
      requiresManualGrading: reqManual
    });

    const qData = {
      module_id: questionModuleId,
      type: questionForm.type,
      question_text: questionForm.questionText.trim(),
      image_url: questionForm.imageUrl.trim() || null,
      options: finalOptionsPayload,
      correct_answer: parsedCorrect || null,
      sort_order: editingQuestion ? (editingQuestion.sortOrder || 0) : questions.filter(q => q.moduleId === questionModuleId).length + 1
    };

    try {
      let nextQs = [...questions];
      if (editingQuestion) {
        const { error } = await supabase
          .from('tutor_training_questions')
          .update(qData)
          .eq('id', editingQuestion.id);
        if (error) throw error;

        nextQs = questions.map(q => q.id === editingQuestion.id ? {
          ...q,
          type: qData.type,
          questionText: qData.question_text,
          imageUrl: qData.image_url || undefined,
          options: parsedOptions || undefined,
          correctAnswer: qData.correct_answer || undefined,
          requiresManualGrading: reqManual
        } : q);
        notify('測驗題目已順利更新', 'success');
      } else {
        const newId = `q-${Date.now()}`;
        const { error } = await supabase
          .from('tutor_training_questions')
          .insert([{ id: newId, ...qData }]);
        if (error) throw error;

        nextQs.push({
          id: newId,
          moduleId: qData.module_id,
          type: qData.type,
          questionText: qData.question_text,
          imageUrl: qData.image_url || undefined,
          options: parsedOptions || undefined,
          correctAnswer: qData.correct_answer || undefined,
          sortOrder: qData.sort_order,
          requiresManualGrading: reqManual
        });
        notify('成功新增測驗題目', 'success');
      }

      setQuestions(nextQs);
      syncToLocalStorage(modules, nextQs, submissions);
      setIsQuestionModalOpen(false);
      setEditingQuestion(null);
    } catch (err: any) {
      handleSupabaseError(err, notify);
    }
  };

  const handleAddQuestionClick = (modId: string) => {
    setQuestionModuleId(modId);
    setEditingQuestion(null);
    setQuestionForm({
      type: 'mc',
      questionText: '',
      imageUrl: '',
      choicesText: '選項 A\n選項 B\n選項 C',
      fillAnswersText: '選項 A',
      matchingText: '左邊項目1 : 右邊配對1\n左邊項目2 : 右邊配對2',
      shortAnswerRubric: '請詳細回答 Scratch 對應事件的作法。',
      requiresManualGrading: false
    });
    setIsQuestionModalOpen(true);
  };

  const handleEditQuestionClick = (q: TrainingQuestion) => {
    setEditingQuestion(q);
    setQuestionModuleId(q.moduleId);

    let choiceTextVal = '';
    let fillAnsVal = '';
    let matchTextVal = '';
    let shortRubricVal = '';

    if (q.type === 'mc') {
      try {
        const arr = JSON.parse(q.options || '[]');
        choiceTextVal = arr.join('\n');
      } catch {
        choiceTextVal = q.options || '';
      }
      fillAnsVal = q.correctAnswer || '';
    } else if (q.type === 'fill') {
      fillAnsVal = q.correctAnswer || '';
    } else if (q.type === 'matching') {
      try {
        const obj = JSON.parse(q.correctAnswer || '{}');
        matchTextVal = Object.entries(obj).map(([l, r]) => `${l} : ${r}`).join('\n');
      } catch {
        matchTextVal = q.correctAnswer || '';
      }
    } else if (q.type === 'short') {
      shortRubricVal = q.correctAnswer || '';
    }

    setQuestionForm({
      type: q.type,
      questionText: q.questionText,
      imageUrl: q.imageUrl || '',
      choicesText: choiceTextVal,
      fillAnswersText: fillAnsVal,
      matchingText: matchTextVal,
      shortAnswerRubric: shortRubricVal,
      requiresManualGrading: q.requiresManualGrading || false
    });
    setIsQuestionModalOpen(true);
  };

  const handleDeleteQuestion = (qId: string) => {
    showModal({
      title: '刪除此測驗題目',
      message: '確定要在本模組內完全刪除此道題目嗎？',
      confirmLabel: '確認刪除',
      confirmColor: 'red',
      onConfirm: async () => {
        try {
          const { error } = await supabase.from('tutor_training_questions').delete().eq('id', qId);
          if (error) throw error;

          const updatedQs = questions.filter(q => q.id !== qId);
          setQuestions(updatedQs);
          syncToLocalStorage(modules, updatedQs, submissions);
          notify('題目已刪除', 'success');
        } catch (err: any) {
          handleSupabaseError(err, notify);
        }
      }
    });
  };

  // Trainee Actions: Submit Exam Answers
  const handleSubmitQuiz = async () => {
    if (!selectedModule) return;

    const moduleQs = questions.filter(q => q.moduleId === selectedModule.id)
      .sort((a,b) => (a.sortOrder || 0) - (b.sortOrder || 0));

    if (moduleQs.length === 0) {
      notify('此培訓模組目前不包含任何題目，無須作答。', 'info');
      return;
    }

    // Auto-grading standard types (MC, FILL, MATCHING)
    let totalQs = moduleQs.length;
    let autoScorePoints = 0;
    let hasShortAnswer = false;

    moduleQs.forEach(q => {
      const isCorrect = checkTraineeAnswer(q, traineeAnswers[q.id]);
      if (q.type === 'short' || q.requiresManualGrading) {
        hasShortAnswer = true;
      } else {
        if (isCorrect) {
          autoScorePoints += 1;
        }
      }
    });

    // Score is fraction of non-short-answer questions for auto calculation, standard ratio scale:
    const autoGradedCount = moduleQs.filter(q => q.type !== 'short' && !q.requiresManualGrading).length;
    let examScore = 0;
    if (autoGradedCount > 0) {
      examScore = Math.round((autoScorePoints / autoGradedCount) * 100);
    } else {
      // In case there is only short responses or manual review needed items
      examScore = 0;
    }

    const subId = `sub-${Date.now()}`;
    const submissionData = {
      id: subId,
      user_id: user.id,
      module_id: selectedModule.id,
      status: 'pending_review',
      answers: JSON.stringify(traineeAnswers),
      score: examScore,
      submitted_at: getNowTimestamp(),
      notes: hasShortAnswer 
        ? '含有簡答題，等待主考校長手動批改！' 
        : `本測驗客觀卷全數完成，已取得系統登分: ${examScore} 分，等待主考官手動審查批核。`
    };

    try {
      // Create record
      const { error } = await supabase
        .from('tutor_training_submissions')
        .insert([submissionData]);
      if (error) throw error;

      const userSubmissionRecord: TrainingSubmission = {
        id: subId,
        userId: user.id,
        moduleId: selectedModule.id,
        status: submissionData.status as any,
        answers: submissionData.answers,
        score: submissionData.score,
        submittedAt: submissionData.submitted_at,
        notes: submissionData.notes
      };

      const updatedSubs = [...submissions, userSubmissionRecord];
      setSubmissions(updatedSubs);
      syncToLocalStorage(modules, questions, updatedSubs);

      notify(hasShortAnswer 
        ? '答案已呈交！包含部分需手動審判之題型。系統已登載您本次分項成績並提示 Master 校長！' 
        : `測驗提交成功並已登分！自動計算評分為: ${examScore} 分。主考官批核後如發現錯誤，系統會提示您點選並重新改正。`, 'success');
      
      setSelectedModule(null);
      setActiveVideoIndex(0);
      setTraineeAnswers({});
      setCheckedAnswers({});
    } catch (err: any) {
      handleSupabaseError(err, notify);
    }
  };

  // Helper verifying answer correctness
  const checkTraineeAnswer = (q: TrainingQuestion, traineeAns: string): boolean => {
    if (!traineeAns) return false;
    
    if (q.type === 'mc') {
      return traineeAns.trim().toLowerCase() === (q.correctAnswer || '').trim().toLowerCase();
    } else if (q.type === 'fill') {
      // Match exactly or support split variations
      const correctTargets = (q.correctAnswer || '').split(',').map(s => s.trim().toLowerCase());
      return correctTargets.includes(traineeAns.trim().toLowerCase());
    } else if (q.type === 'matching') {
      try {
        const correctMap = JSON.parse(q.correctAnswer || '{}');
        const userMap = JSON.parse(traineeAns);
        
        let allCorrect = true;
        Object.keys(correctMap).forEach(key => {
          if (String(correctMap[key]).trim().toLowerCase() !== String(userMap[key]).trim().toLowerCase()) {
            allCorrect = false;
          }
        });
        return allCorrect;
      } catch {
        return false;
      }
    }
    return false;
  };

  // Master Action: Grade Submission
  const handleOpenGrading = (sub: TrainingSubmission) => {
    setGradingSubmission(sub);
    setGradingComment(sub.notes || '');
    
    // Preset automatic scores inside manual grades or standard
    setManualGrades({ 'final': sub.score || 0 });
  };

  const handleSaveGrading = async () => {
    if (!gradingSubmission) return;

    const finalScore = manualGrades['final'] || 0;
    const updData = {
      score: finalScore,
      notes: gradingComment.trim() || '批改完成。',
      status: 'graded'
    };

    try {
      const { error } = await supabase
        .from('tutor_training_submissions')
        .update(updData)
        .eq('id', gradingSubmission.id);
      if (error) throw error;

      const updatedSubs = submissions.map(s => s.id === gradingSubmission.id ? {
        ...s,
        score: finalScore,
        notes: updData.notes,
        status: 'graded' as const
      } : s);

      setSubmissions(updatedSubs);
      syncToLocalStorage(modules, questions, updatedSubs);
      notify('評分與評語已順利同步發布！', 'success');
      setGradingSubmission(null);
    } catch (err: any) {
      handleSupabaseError(err, notify);
    }
  };

  // Find newest trainee submission status with 100% correct pass check
  const getSubStatusForModule = (mId: string) => {
    const userSubs = submissions.filter(s => s.userId === user.id && s.moduleId === mId);
    if (userSubs.length === 0) return { label: '未開始', style: 'bg-gray-100 text-gray-500', isStarted: false, count: 0 };
    
    // Pick highest or newest
    const newest = userSubs.sort((a,b) => b.submittedAt.localeCompare(a.submittedAt))[0];
    if (newest.status === 'completed') {
      const isFailed = (newest.score ?? 0) < 100;
      return { 
        label: isFailed ? `不合格: ${newest.score} 分 (存在錯漏，須改正 ❌)` : `自動評分: ${newest.score} 分 (完全正確 🎉)`, 
        style: isFailed 
          ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 font-bold border border-rose-200 dark:border-rose-800 animate-pulse' 
          : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 font-bold', 
        isStarted: true, 
        score: newest.score 
      };
    } else if (newest.status === 'graded') {
      const isFailed = (newest.score ?? 0) < 100;
      return { 
        label: isFailed ? `未達標: ${newest.score} 分 (批核有誤，須改正 ❌)` : `審批通過: ${newest.score} 分 (完全正確 🎉)`, 
        style: isFailed 
          ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 font-bold border border-rose-200 dark:border-rose-800 animate-pulse' 
          : 'bg-brand-blue/10 text-brand-blue font-bold', 
        isStarted: true, 
        score: newest.score 
      };
    } else {
      return { 
        label: '已送出，待批改 ⏳', 
        style: 'bg-amber-50 text-amber-600 dark:bg-amber-950/30 dark:text-amber-400 font-bold', 
        isStarted: true 
      };
    }
  };

  const handleDeleteSubmission = async (subId: string, traineeName: string) => {
    if (!canManage) return;

    showModal({
      title: '刪除測驗填答紀錄',
      message: `確定要刪除「${traineeName}」的此筆測驗提交紀錄嗎？刪除後該學員可能需要重新進行此模組測驗，且此操作無法復原！`,
      confirmLabel: '確認刪除',
      confirmColor: 'red',
      onConfirm: async () => {
        try {
          const { error } = await supabase
            .from('tutor_training_submissions')
            .delete()
            .eq('id', subId);
          if (error) throw error;

          const updatedSubs = submissions.filter(s => s.id !== subId);
          setSubmissions(updatedSubs);
          syncToLocalStorage(modules, questions, updatedSubs);
          notify('測驗紀錄已成功刪除！', 'success');
        } catch (err: any) {
          handleSupabaseError(err, notify);
        }
      }
    });
  };

  const getTraineeSubmissionsForGrading = useMemo(() => {
    // Return all submissions matching trainee users
    return submissions
      .filter(sub => {
        const u = users.find(usr => usr.id === sub.userId);
        if (!u) return false;
        // Restrict to their own branch if not Master
        if (!isMaster && u.branchId !== user.branchId) return false;
        return true;
      })
      .map(sub => {
        const u = users.find(usr => usr.id === sub.userId);
        const mod = modules.find(m => m.id === sub.moduleId);
        const branchObj = branches.find(b => b.id === u?.branchId);
        return {
          ...sub,
          traineeName: u?.fullName || u?.username || '學員導師',
          branchName: branchObj ? branchObj.name : '未知分校',
          moduleTitle: mod?.title || '未知主題'
        };
      })
      .sort((a,b) => b.submittedAt.localeCompare(a.submittedAt));
  }, [submissions, users, modules, isMaster, user.branchId, branches]);

  return (
    <div className="space-y-6" id="tutor_training_portal">
      {/* HEADER ROW */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xs">
        <div className="space-y-1">
          <h2 className="text-xl md:text-2xl font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <GraduationCap className="w-7 h-7 text-brand-teal" />
            <span>🌟 實習導師與教材培訓中心</span>
          </h2>
          <p className="text-xs text-gray-400 font-bold">
            Master 規劃雲端影片與互動題庫，提升實習導師及教職夥伴的現場教學品質。
          </p>
        </div>

        {/* TABS SELECTOR */}
        <div className="flex gap-2 bg-gray-50 dark:bg-dark-bg/60 p-1 rounded-2xl border dark:border-dark-border">
          <button
            onClick={() => { setActiveTab('courses'); setSelectedModule(null); }}
            className={`px-4 py-2 rounded-xl text-xs font-black transition-all ${
              activeTab === 'courses'
                ? 'bg-white dark:bg-dark-card text-brand-teal shadow-xs'
                : 'text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
            }`}
          >
            培訓課程
          </button>

          {canManage && (
            <>
              <button
                onClick={() => { setActiveTab('management'); setSelectedModule(null); }}
                className={`px-4 py-2 rounded-xl text-xs font-black transition-all ${
                  activeTab === 'management'
                    ? 'bg-white dark:bg-dark-card text-brand-teal shadow-xs'
                    : 'text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                設課與題庫設定
              </button>
              <button
                onClick={() => { setActiveTab('grading'); setSelectedModule(null); }}
                className={`px-4 py-2 rounded-xl text-xs font-black transition-all ${
                  activeTab === 'grading'
                    ? 'bg-white dark:bg-dark-card text-brand-teal shadow-xs'
                    : 'text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                學員測驗批改 ({pendingGradingCount})
              </button>
              <button
                onClick={() => { setActiveTab('progress'); setSelectedModule(null); }}
                className={`px-4 py-2 rounded-xl text-xs font-black transition-all ${
                  activeTab === 'progress'
                    ? 'bg-white dark:bg-dark-card text-brand-teal shadow-xs'
                    : 'text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                }`}
              >
                導師考核進度
              </button>
            </>
          )}
        </div>
      </div>

      {loading ? (
        <div className="p-12 text-center bg-white dark:bg-dark-card rounded-[2.5rem] border dark:border-dark-border space-y-3">
          <div className="w-10 h-10 border-4 border-brand-teal/30 border-t-brand-teal rounded-full animate-spin mx-auto" />
          <p className="text-xs text-gray-400 font-black">同步雲端培訓教材中，請稍候...</p>
        </div>
      ) : (
        <>
          {/* ==================== TAB 1: USER COURSE PORTAL ==================== */}
          {activeTab === 'courses' && (
            <div className="space-y-6">
              {/* If single module has been selected to perform training and run exams */}
              {selectedModule ? (
                <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border p-6 md:p-8 space-y-6">
                  {/* Back title */}
                  <button 
                    onClick={() => setSelectedModule(null)}
                    className="flex items-center gap-1.5 text-xs font-black text-gray-400 hover:text-brand-teal transition-all"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span>返回培訓列表</span>
                  </button>

                  <div className="border-b pb-4 dark:border-dark-border">
                    <h3 className="text-lg font-black text-gray-900 dark:text-gray-100">
                      📝 當前進行：{selectedModule.title}
                    </h3>
                    {selectedModule.description && (
                      <p className="text-xs text-gray-400 font-semibold mt-1">
                        {selectedModule.description}
                      </p>
                    )}
                  </div>

                  {(() => {
                    const userSubs = submissions.filter(s => s.userId === user.id && s.moduleId === selectedModule.id);
                    const newest = userSubs.sort((a,b) => b.submittedAt.localeCompare(a.submittedAt))[0];
                    if (!newest) return null;

                    if (newest.status === 'pending_review') {
                      return (
                        <div className="p-4 bg-amber-50 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/40 rounded-2xl flex items-start gap-2.5">
                          <Clock className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                          <div className="space-y-1">
                            <h4 className="text-xs font-black text-amber-800 dark:text-amber-400">目前答案已提交，等待主考官手動核閱批改中 ⏳</h4>
                            <p className="text-[10px] text-amber-600 dark:text-amber-500 font-semibold">
                              提報時間：{new Date(newest.submittedAt).toLocaleString()}。在 Master 校長核定並公告新分數前，您無需進行重複補考。
                            </p>
                          </div>
                        </div>
                      );
                    }

                    const isFailed = (newest.score ?? 0) < 100;
                    if (isFailed) {
                      return (
                        <div className="p-4 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/40 rounded-2xl flex items-start gap-2.5 border-l-4 border-l-rose-500">
                          <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5 animate-pulse" />
                          <div className="space-y-1">
                            <h4 className="text-xs font-black text-rose-800 dark:text-rose-400">⚠️ 培訓考核答卷中存在錯誤！請根據提示進行改正</h4>
                            <p className="text-[10px] text-rose-600 dark:text-rose-500 font-semibold">
                              您的最新測驗得分為：<b className="text-rose-700 dark:text-rose-300 text-xs font-black underline">{newest.score} 分</b> (校方合格底限為 100% 完全正確)。系統已在下方為您標註前次回答錯誤的題目，請配合正確解答進行改正並調整選項，隨後再次「送出測驗成果」。
                            </p>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div className="p-4 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/40 rounded-2xl flex items-start gap-2.5">
                        <CheckCircle className="w-5 h-5 text-emerald-500 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <h4 className="text-xs font-black text-emerald-800 dark:text-emerald-400">🎉 恭喜！您已獲得本培訓項目完全正確的合格認證！</h4>
                          <p className="text-[10px] text-emerald-600 dark:text-emerald-500 font-semibold">
                            您的最終考核得分：<b className="text-emerald-700 dark:text-emerald-300 text-xs font-black">{newest.score} 分</b>（完全正確滿分，無任何錯漏）。
                          </p>
                        </div>
                      </div>
                    );
                  })()}

                  {/* VIDEO DRIVE WATCH */}
                  {(() => {
                    const videoUrls = selectedModule.videoUrl
                      ? selectedModule.videoUrl.split(/[\n,;]+/).map(url => url.trim()).filter(url => url.length > 0)
                      : [];
                    if (videoUrls.length === 0) return null;

                    const activeVideoUrl = videoUrls[activeVideoIndex] || videoUrls[0] || '';

                    return (
                      <div className="bg-gray-50 dark:bg-dark-bg/60 p-5 rounded-2xl border dark:border-dark-border space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b dark:border-dark-border/60 font-black">
                          <div className="flex items-center gap-2">
                            <Video className="w-5 h-5 text-brand-pink" />
                            <h4 className="text-xs font-black text-gray-800 dark:text-gray-200">
                              第一步：觀看教學影片 ({videoUrls.length > 1 ? `${activeVideoIndex + 1} / ${videoUrls.length}` : '共 1 部'})
                            </h4>
                          </div>

                          <div className="flex flex-wrap gap-2 items-center">
                            {videoUrls.length > 1 && (
                              <div className="flex bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl p-1 gap-1 shadow-inner">
                                {videoUrls.map((_, idx) => (
                                  <button
                                    key={idx}
                                    type="button"
                                    onClick={() => setActiveVideoIndex(idx)}
                                    className={`px-2.5 py-1 text-[10px] font-black rounded-lg transition-all ${
                                      activeVideoIndex === idx
                                        ? 'bg-brand-pink text-white shadow-xs'
                                        : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100'
                                    }`}
                                  >
                                    影片 {idx + 1}
                                  </button>
                                ))}
                              </div>
                            )}

                            {activeVideoUrl && (
                              <a 
                                href={activeVideoUrl} 
                                target="_blank" 
                                rel="noopener noreferrer"
                                className="flex items-center gap-1 px-3 py-1 bg-white dark:bg-dark-card shadow-xs rounded-xl text-[11px] font-black hover:text-brand-teal transition-all text-gray-600 border dark:border-dark-border"
                              >
                                <span>另開大視窗</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        </div>
                        
                        {/* Video Embed Placeholder style or Iframe if embeddable */}
                        {activeVideoUrl && (
                          <div className="aspect-video w-full max-w-3xl mx-auto bg-black rounded-xl overflow-hidden relative border dark:border-dark-border shadow-inner">
                            {activeVideoUrl.includes('drive.google.com') && activeVideoUrl.includes('file/d/') ? (
                              <iframe 
                                src={activeVideoUrl.replace('/view', '/preview').split('?').shift() + '?autoplay=0'} 
                                className="w-full h-full"
                                allow="autoplay; encrypted-media"
                                title={`Tutor Training Video - ${activeVideoIndex + 1}`}
                              />
                            ) : (
                              <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-6 space-y-3">
                                <Video className="w-12 h-12 text-gray-600 animate-pulse" />
                                <div className="space-y-1">
                                  <p className="text-xs text-white font-black">Google Drive 授權影片或外部影片</p>
                                  <p className="text-[10px] text-gray-400 font-semibold max-w-sm">請直接複製或點按上方或下方按鈕進行另開視窗觀看，觀看結束後再返回此頁完成測驗題目。</p>
                                </div>
                                <a
                                  href={activeVideoUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-4 py-2 bg-brand-pink text-white text-xs font-black rounded-lg hover:bg-brand-pink/90 transition-all shadow-md shadow-brand-pink/20"
                                >
                                  前往外部播放頁面觀看
                                </a>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* EXAM / QUIZ PART */}
                  <div className="space-y-4">
                    <div className="flex items-center gap-2 border-b pb-2 dark:border-dark-border">
                      <FileText className="w-5 h-5 text-brand-blue" />
                      <h4 className="text-xs font-black text-gray-800 dark:text-gray-200">第二步：完成學術或教學常識測驗</h4>
                    </div>

                    {questions.filter(q => q.moduleId === selectedModule.id).length === 0 ? (
                      <p className="text-xs text-gray-400 py-6 text-center">😊 該模組內目前尚不提供任何線上題目，學員閱畢該培訓即可點按下方完訓送出。</p>
                    ) : (
                      <div className="space-y-6">
                        {questions.filter(q => q.moduleId === selectedModule.id)
                          .sort((a,b) => (a.sortOrder || 0) - (b.sortOrder || 0))
                          .map((q, idx) => {
                            const studentAns = traineeAnswers[q.id] || '';
                            
                            // Check if their last submission's answer was incorrect for this question
                            let previousAnsErrorInfo = null;
                            const userSubs = submissions.filter(s => s.userId === user.id && s.moduleId === selectedModule.id);
                            const newest = userSubs.sort((a,b) => b.submittedAt.localeCompare(a.submittedAt))[0];
                            if (newest && (newest.status === 'completed' || newest.status === 'graded')) {
                              try {
                                const parsedLastAnswers = JSON.parse(newest.answers || '{}');
                                const lastAnswer = parsedLastAnswers[q.id] || '';
                                if (q.type !== 'short' && !q.requiresManualGrading) {
                                  const wasLastCorrect = checkTraineeAnswer(q, lastAnswer);
                                  if (!wasLastCorrect && lastAnswer) {
                                    let lastDesc = lastAnswer;
                                    let correctDesc = q.correctAnswer || '';
                                    if (q.type === 'matching') {
                                      try {
                                        const uMap = JSON.parse(lastAnswer);
                                        const cMap = JSON.parse(q.correctAnswer || '{}');
                                        lastDesc = Object.keys(cMap).map(k => `${k}➔${uMap[k] || '未答'}`).join(', ');
                                        correctDesc = Object.keys(cMap).map(k => `${k}➔${cMap[k]}`).join(', ');
                                      } catch {}
                                    }
                                    previousAnsErrorInfo = {
                                      lastAnswer: lastDesc,
                                      correctAnswer: correctDesc
                                    };
                                  }
                                }
                              } catch (e) {
                                console.error(e);
                              }
                            }

                            return (
                              <div key={q.id} className="p-5 bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl shadow-xs space-y-3">
                                <div className="flex items-start justify-between gap-3">
                                  <div className="space-y-1">
                                    <span className="text-[9px] font-black bg-gray-100 dark:bg-dark-bg/80 text-gray-600 dark:text-gray-300 px-2.5 py-1 rounded-md uppercase tracking-wider block w-max">
                                      第 {idx + 1} 題 ({q.type === 'mc' ? '單一選擇' : q.type === 'fill' ? '填空填充' : q.type === 'matching' ? '左與右配對' : '開放式短答題'})
                                    </span>
                                    <h5 className="text-xs font-black text-gray-900 dark:text-gray-100 leading-relaxed">
                                      {q.questionText}
                                    </h5>
                                  </div>
                                </div>

                                {previousAnsErrorInfo && (
                                  <div className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl space-y-1 animate-fade-in text-[11px]">
                                    <p className="font-extrabold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                                      <span className="shrink-0 font-extrabold uppercase bg-rose-500 text-white px-1.5 py-0.5 rounded text-[8px]">前次答卷有誤 (Mistake)</span>
                                      <span>您的前次選擇為：<b className="underline decoration-wavy">{previousAnsErrorInfo.lastAnswer}</b></span>
                                    </p>
                                    <p className="text-gray-500 dark:text-gray-400 font-bold">
                                      💡 本題正確答案應為：<b className="text-emerald-600 dark:text-emerald-400 font-extrabold">{previousAnsErrorInfo.correctAnswer}</b>。請對本題答案進行補正！
                                    </p>
                                  </div>
                                )}

                                {/* Supported Image if present */}
                                {q.imageUrl && (
                                  <div className="max-w-2xl border rounded-xl overflow-hidden shadow-sm bg-gray-50 dark:bg-dark-bg/40 p-1">
                                    <UploadCcImage src={q.imageUrl} alt="題目搭配圖" className="h-[250px] sm:h-[350px] md:h-[400px]" />
                                  </div>
                                )}

                                {/* RENDER INTERACTIVE INPUT BY TYPE */}
                                {q.type === 'mc' && q.options && (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                                    {(JSON.parse(q.options) as string[]).map((opt) => (
                                      <label 
                                        key={opt}
                                        className={`p-3 rounded-xl border text-xs font-semibold cursor-pointer transition-all flex items-center gap-2 ${
                                          studentAns === opt 
                                            ? 'border-brand-teal bg-brand-teal/5 text-brand-teal dark:border-brand-teal dark:bg-transparent'
                                            : 'border-gray-200 dark:border-dark-border hover:bg-gray-50 dark:hover:bg-dark-card'
                                        }`}
                                      >
                                        <input 
                                          type="radio" 
                                          name={`q-${q.id}`} 
                                          value={opt}
                                          checked={studentAns === opt}
                                          onChange={() => {
                                            setTraineeAnswers(prev => ({ ...prev, [q.id]: opt }));
                                            setCheckedAnswers(prev => ({ ...prev, [q.id]: { clicked: false, isCorrect: false } }));
                                          }}
                                          className="text-brand-teal focus:ring-brand-teal"
                                        />
                                        <span>{opt}</span>
                                      </label>
                                    ))}
                                  </div>
                                )}

                                {q.type === 'fill' && (
                                  <div className="pt-1">
                                    <input 
                                      type="text"
                                      placeholder="請鍵入適當的填空內容..."
                                      value={studentAns}
                                      onChange={(e) => {
                                        setTraineeAnswers(prev => ({ ...prev, [q.id]: e.target.value }));
                                        setCheckedAnswers(prev => ({ ...prev, [q.id]: { clicked: false, isCorrect: false } }));
                                      }}
                                      className="w-full sm:max-w-md px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-semibold text-gray-800 dark:text-gray-100 outline-none focus:border-brand-teal"
                                    />
                                  </div>
                                )}

                                {/* MATCHING VIEW UI - TRAINEE */}
                                {q.type === 'matching' && q.options && (
                                  <div className="pt-2 space-y-2 max-w-lg">
                                    <p className="text-[10px] text-gray-400 font-black">選擇右手邊各選項最合適的關聯物件：</p>
                                    {(() => {
                                      const leftTerms = JSON.parse(q.options) as string[];
                                      // Right terms extract from correctAnswers as choices
                                      let rightChoices: string[] = [];
                                      try {
                                        const correctMapping = JSON.parse(q.correctAnswer || '{}');
                                        rightChoices = Object.values(correctMapping) as string[];
                                        // Simple shuffle array to create visual mismatch
                                        rightChoices = rightChoices.sort(() => 0.5 - Math.random());
                                      } catch {
                                        rightChoices = [];
                                      }

                                      // Parse trainee matching answers (which will be a JSON map)
                                      let parsedTraineeMatch: Record<string, string> = {};
                                      try {
                                        parsedTraineeMatch = studentAns ? JSON.parse(studentAns) : {};
                                      } catch (_) {
                                        parsedTraineeMatch = {};
                                      }

                                      return (
                                        <div className="space-y-1.5">
                                          {leftTerms.map(term => {
                                            const matchedValue = parsedTraineeMatch[term] || '';
                                            return (
                                              <div key={term} className="flex items-center gap-2 justify-between p-2 bg-gray-50 dark:bg-dark-bg/60 rounded-xl border dark:border-dark-border">
                                                <span className="text-xs font-black text-gray-700 dark:text-gray-300 ml-1">{term}</span>
                                                <ChevronRight className="w-4 h-4 text-gray-300" />
                                                <select
                                                  value={matchedValue}
                                                  onChange={(e) => {
                                                    const nextMap = { ...parsedTraineeMatch, [term]: e.target.value };
                                                    setTraineeAnswers(prev => ({ ...prev, [q.id]: JSON.stringify(nextMap) }));
                                                    setCheckedAnswers(prev => ({ ...prev, [q.id]: { clicked: false, isCorrect: false } }));
                                                  }}
                                                  className="px-2 py-1 bg-white dark:bg-dark-card border rounded-lg text-xs font-black text-gray-600 dark:text-gray-300 outline-none"
                                                >
                                                  <option value="">-- 請選擇正確配配項目 --</option>
                                                  {rightChoices.map(rc => (
                                                    <option key={rc} value={rc}>{rc}</option>
                                                  ))}
                                                </select>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      );
                                    })()}
                                  </div>
                                )}

                                {q.type === 'short' && (
                                  <div className="pt-1">
                                    <textarea 
                                      rows={3}
                                      placeholder="請輸入您的手寫簡述答案或心得..."
                                      value={studentAns}
                                      onChange={(e) => {
                                        setTraineeAnswers(prev => ({ ...prev, [q.id]: e.target.value }));
                                        setCheckedAnswers(prev => ({ ...prev, [q.id]: { clicked: false, isCorrect: false } }));
                                      }}
                                      className="w-full px-3 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-semibold text-gray-800 dark:text-gray-100 outline-none focus:border-brand-teal"
                                    />
                                  </div>
                                )}

                                {/* Instant Self Grading Panel ("系統即時刻對") */}
                                {canManage && q.type !== 'short' && !q.requiresManualGrading && (
                                  <div className="flex items-center gap-3 mt-3 pt-2 border-t border-gray-100 dark:border-dark-border">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const ans = traineeAnswers[q.id] || '';
                                        if (!ans || (q.type === 'matching' && Object.keys(JSON.parse(ans || '{}')).length === 0)) {
                                          notify('請先填寫或選擇答案後，再進行即時核對！', 'info');
                                          return;
                                        }
                                        const isCorrect = checkTraineeAnswer(q, ans);
                                        setCheckedAnswers(prev => ({
                                          ...prev,
                                          [q.id]: { clicked: true, isCorrect }
                                        }));
                                      }}
                                      className="px-3 py-1.5 bg-brand-teal/10 hover:bg-brand-teal/20 text-brand-teal text-[11px] font-black rounded-lg transition-all flex items-center gap-1.5"
                                    >
                                      <CheckCircle className="w-3.5 h-3.5" />
                                      <span>即時核對 (Instant Check)</span>
                                    </button>

                                    {checkedAnswers[q.id]?.clicked && (
                                      <span className={`text-[11px] font-black flex items-center gap-1.5 animate-fade-in ${
                                        checkedAnswers[q.id]?.isCorrect 
                                          ? 'text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20 px-2.5 py-1 rounded-lg' 
                                          : 'text-rose-600 bg-rose-50 dark:bg-rose-950/20 px-2.5 py-1 rounded-lg'
                                      }`}>
                                        {checkedAnswers[q.id]?.isCorrect ? (
                                          <>🎉 答案完全正確！超級棒！</>
                                        ) : (
                                          <>✗ 答案不太對，請試試別的選項！</>
                                        )}
                                      </span>
                                    )}
                                  </div>
                                )}

                                {(q.type === 'short' || q.requiresManualGrading) && (
                                  <div className="mt-3 pt-2 border-t border-dashed border-gray-200 dark:border-dark-border">
                                    <span className="text-[10px] text-amber-500 bg-amber-50 dark:bg-amber-950/20 px-2 py-1 rounded-lg font-bold inline-flex items-center gap-1">
                                      💡 本題設為 Master 教長手動批改題型，送出後會由主考官進行人工審查與最終等級核給。
                                    </span>
                                  </div>
                                )}

                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>

                  {/* BOTTOM SUBMIT COMMANDS */}
                  <div className="flex justify-end gap-3 pt-4 border-t dark:border-dark-border">
                    <button
                      onClick={() => { setSelectedModule(null); setActiveVideoIndex(0); setTraineeAnswers({}); }}
                      className="px-5 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-600 dark:text-gray-300 rounded-xl text-xs font-black transition-all"
                    >
                      取消填答
                    </button>
                    <button
                      onClick={handleSubmitQuiz}
                      className="px-6 py-2.5 bg-brand-teal text-white rounded-xl text-xs font-black hover:bg-brand-teal/90 shadow-md shadow-brand-teal/20 transition-all flex items-center gap-1.5"
                    >
                      <Save className="w-4 h-4" />
                      <span>送出測驗成果</span>
                    </button>
                  </div>

                </div>
              ) : (
                /* Trainee List of Modules with top progress banner */
                <div className="space-y-6">
                  {(() => {
                    const stats = getUserStats(user.id, user.role, user.branchId || '');
                    
                    return (
                      <div className="p-5 md:p-6 bg-linear-to-r from-brand-teal/5 to-brand-blue/5 dark:from-brand-teal/10 dark:to-brand-blue/10 rounded-[2rem] border-2 border-brand-teal/20 dark:border-brand-teal/30 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                        <div className="space-y-1 w-full sm:max-w-xl">
                          <h4 className="text-xs font-black text-brand-teal uppercase tracking-wider flex items-center gap-1.5">
                            <Award className="w-4.5 h-4.5 text-brand-teal" />
                            <span>📊 個人培訓學術與考核進度 (My Training Progress)</span>
                          </h4>
                          <p className="text-[11px] text-gray-500 font-bold">
                            親愛的 <b>{user.fullName || user.username}</b> 老師，目前在所屬職務角色與校區配置下，您的認證進度如下：
                          </p>
                          
                          {/* Inner progress bar */}
                          <div className="pt-2 flex items-center gap-3">
                            <div className="flex-1 h-3 bg-gray-200/60 dark:bg-dark-bg/60 rounded-full overflow-hidden border dark:border-dark-border relative estimation-bar">
                              <div 
                                className="h-full bg-linear-to-r from-brand-teal to-brand-blue rounded-full transition-all"
                                style={{ width: `${stats.percentage}%` }}
                              />
                            </div>
                            <span className="text-xs font-black text-brand-teal shrink-0">
                              {stats.percentage}% ({stats.completedCount} / {stats.totalCount} 項)
                            </span>
                          </div>
                        </div>

                        <button
                          onClick={() => setSelectedProfileUser(user)}
                          className="shrink-0 px-4 py-2 bg-brand-teal text-white text-xs font-black rounded-xl hover:bg-brand-teal/90 transition-all shadow-md shadow-brand-teal/15 flex items-center gap-1"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>查看我的考核履歷 & 考卷評語</span>
                        </button>
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {(() => {
                    const filteredModules = modules.filter(m => {
                      if (canManage) return true; // Admins / Masters see all modules
                      
                      // Check role restriction
                      if (m.allowedRoles && m.allowedRoles.length > 0) {
                        if (!m.allowedRoles.includes(user.role)) return false;
                      }
                      
                      // Check branch restriction
                      if (m.allowedBranches && m.allowedBranches.length > 0) {
                        if (!m.allowedBranches.includes(user.branchId)) return false;
                      }
                      
                      return true;
                    });

                    if (filteredModules.length === 0) {
                      return (
                        <div className="md:col-span-2 p-12 text-center bg-white dark:bg-dark-card rounded-[2.5rem] border dark:border-dark-border">
                          <p className="text-xs text-gray-400 font-bold">目前無您所屬身份或代表校區可存取的培訓模組，如有疑問請聯絡系統管理員。</p>
                        </div>
                      );
                    }

                    return filteredModules.map(m => {
                      const status = getSubStatusForModule(m.id);
                      const mQs = questions.filter(q => q.moduleId === m.id);
                      return (
                        <div key={m.id} className="bg-white dark:bg-dark-card rounded-3xl border-2 dark:border-dark-border p-6 shadow-xs flex flex-col justify-between hover:shadow-md transition-all">
                          <div className="space-y-4">
                            <div className="flex justify-between items-start">
                              <span className={`px-2.5 py-1 rounded-lg text-[9px] font-black tracking-wider uppercase ${status.style}`}>
                                {status.label}
                              </span>
                              <span className="text-[10px] text-gray-400 font-semibold flex items-center gap-0.5">
                                <Clock className="w-3.5 h-3.5" />
                                {new Date(m.createdAt).toLocaleDateString()}
                              </span>
                            </div>

                            <div className="space-y-1.5">
                              <h3 className="text-base font-black text-gray-950 dark:text-gray-100 leading-tight">
                                {m.title}
                              </h3>
                              {m.description && (
                                <p className="text-xs text-gray-400 font-medium line-clamp-2">
                                  {m.description}
                                </p>
                              )}
                            </div>

                            <div className="flex gap-4 items-center text-[11px] text-gray-400 font-bold bg-gray-50/50 dark:bg-dark-bg/20 p-2.5 rounded-xl border dark:border-dark-border">
                              {(() => {
                                const count = m.videoUrl ? m.videoUrl.split(/[\n,;]+/).map(url => url.trim()).filter(url => url.length > 0).length : 0;
                                return count > 0 ? (
                                  <span className="flex items-center gap-1 text-brand-pink">
                                    <Video className="w-3.5 h-3.5" /> 附帶 {count} 部教學影片 
                                  </span>
                                ) : (
                                  <span className="text-gray-300">無影片</span>
                                );
                              })()}
                              <span>•</span>
                              <span>共 {mQs.length} 道題庫</span>
                            </div>
                          </div>

                          <div className="pt-5 mt-4 border-t dark:border-dark-border flex justify-end">
                            <button
                              onClick={() => handleSelectModule(m)}
                              className="px-4 py-2 bg-brand-teal text-white rounded-xl text-xs font-black hover:bg-brand-teal/95 transition-all shadow-md shadow-brand-teal/15 flex items-center gap-1"
                            >
                              <span>進入課程與測驗</span>
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    });
                  })()}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 2: MANAGEMENT & CREATE QUESTIONS ==================== */}
          {activeTab === 'management' && canManage && (
            <div className="space-y-6">
              <div className="flex justify-between items-center bg-gray-50 dark:bg-dark-bg/20 p-4 rounded-2xl border dark:border-dark-border">
                <span className="text-xs text-gray-500 font-black">
                  目前已發布 <b>{modules.length}</b> 個培訓單元，連帶題目共 <b>{questions.length}</b> 道。
                </span>
                <button
                  onClick={() => {
                    setEditingModule(null);
                    setModuleForm({ title: '', videoUrl: '', description: '' });
                    setIsModuleModalOpen(true);
                  }}
                  className="px-4 py-2 bg-brand-teal hover:bg-brand-teal/90 text-white text-xs font-black rounded-xl shadow-xs transition-all flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>新增培訓模組</span>
                </button>
              </div>

              {/* Modules list with option to manage questions */}
              <div className="space-y-6">
                {modules.map(m => {
                  const moduleQs = questions.filter(q => q.moduleId === m.id)
                    .sort((a,b) => (a.sortOrder || 0) - (b.sortOrder || 0));
                  return (
                    <div key={m.id} className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border p-6 shadow-xs space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b-2 pb-4 dark:border-dark-border">
                        <div className="space-y-1">
                          <h3 className="text-base font-black text-gray-950 dark:text-gray-100">
                            📚 {m.title}
                          </h3>
                          {m.videoUrl && m.videoUrl.split(/[\n,;]+/).map(url => url.trim()).filter(url => url.length > 0).length > 0 && (
                            <div className="space-y-1 mt-0.5">
                              {m.videoUrl.split(/[\n,;]+/).map(url => url.trim()).filter(url => url.length > 0).map((url, idx) => (
                                <a 
                                  key={idx}
                                  href={url} 
                                  target="_blank" 
                                  rel="noopener noreferrer" 
                                  className="text-[10px] text-brand-pink font-semibold hover:underline flex items-center gap-1 max-w-sm sm:max-w-md"
                                >
                                  🎬 影片 {idx + 1}: <span className="truncate">{url}</span>
                                </a>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Mod Controls */}
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleAddQuestionClick(m.id)}
                            className="px-3 py-1.5 bg-brand-blue/10 hover:bg-brand-blue/20 text-brand-blue text-[11px] font-black rounded-lg transition-all flex items-center gap-1"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>新增問題題目</span>
                          </button>
                          <button
                            onClick={() => handleEditModuleClick(m)}
                            className="p-1.5 text-gray-400 hover:text-brand-teal hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg transition-all"
                            title="編輯模組"
                          >
                            <Edit className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDeleteModule(m.id, m.title)}
                            className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-lg transition-all"
                            title="刪除模組"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Questions under this module */}
                      <div className="space-y-3">
                        {moduleQs.length === 0 ? (
                          <div className="p-6 text-center bg-gray-50/50 dark:bg-dark-bg/25 rounded-2xl border border-dashed dark:border-dark-border">
                            <p className="text-[11px] text-gray-400 font-bold">目前無測驗題目。請點按「新增問題題目」按鈕開始上傳！</p>
                          </div>
                        ) : (
                          moduleQs.map((q, idx) => (
                            <div key={q.id} className="p-4 bg-gray-50/50 dark:bg-dark-bg/40 rounded-2xl border dark:border-dark-border flex flex-col md:flex-row justify-between gap-4 items-start md:items-center">
                              <div className="space-y-1 w-full max-w-2xl">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[9px] font-black bg-gray-200 dark:bg-dark-bg text-gray-600 dark:text-gray-300 px-2 py-0.5 rounded uppercase tracking-wider">
                                    Q{idx + 1}
                                  </span>
                                  <span className="text-[9px] font-black bg-purple-50 text-purple-600 px-2 py-0.5 rounded uppercase tracking-wider">
                                    {q.type === 'mc' ? '單選 (MC)' : q.type === 'fill' ? '填空 (Fill)' : q.type === 'matching' ? '配對 (Matching)' : '開放簡答 (Short)'}
                                  </span>
                                  {q.imageUrl && <span className="text-[9px] font-black bg-amber-50 text-amber-600 px-2 py-0.5 rounded flex items-center gap-0.5"><ImageIcon className="w-3 h-3" />含圖</span>}
                                </div>
                                <h4 className="text-xs font-black text-gray-800 dark:text-gray-200 leading-relaxed">
                                  {q.questionText}
                                </h4>
                              </div>

                              <div className="flex gap-2 shrink-0">
                                <button
                                  onClick={() => handleEditQuestionClick(q)}
                                  className="px-2.5 py-1.5 bg-white dark:bg-dark-card border dark:border-dark-border hover:bg-gray-100 dark:hover:bg-dark-bg text-gray-600 dark:text-gray-300 text-[10px] font-black rounded-lg transition-all"
                                >
                                  編輯內容
                                </button>
                                <button
                                  onClick={() => handleDeleteQuestion(q.id)}
                                  className="p-1.5 text-gray-400 hover:text-red-500 rounded-lg"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ==================== TAB 3: SUBMISSIONS GRADING ==================== */}
          {activeTab === 'grading' && canManage && (
            <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border p-6 md:p-8 space-y-6">
              <div className="border-b pb-4 dark:border-dark-border">
                <h3 className="text-sm font-black text-gray-900 dark:text-gray-100">
                  📋 實習導師與人員填答批改列表
                </h3>
                <p className="text-xs text-gray-400 font-bold">
                  審查實習夥伴觀看完畢後的簡答、配對與手寫申論並填入最終考核成績。
                </p>
              </div>

              {getTraineeSubmissionsForGrading.length === 0 ? (
                <div className="p-12 text-center text-gray-400 text-xs font-bold">
                  🍃 暫時無任何提交的測驗需要批改。
                </div>
              ) : (
                <div className="divide-y dark:divide-dark-border">
                  {getTraineeSubmissionsForGrading.map(sub => (
                    <div key={sub.id} className="py-4 flex flex-col md:flex-row justify-between gap-4 items-start md:items-center">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-black text-gray-900 dark:text-gray-200">
                            🧑‍🏫 {sub.traineeName} <span className="text-[10px] text-gray-400 font-bold">({sub.branchName})</span>
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[9px] font-bold ${
                            sub.status === 'pending_review' 
                              ? 'bg-amber-50 text-amber-600' 
                              : sub.status === 'graded' 
                              ? 'bg-brand-blue/10 text-brand-blue' 
                              : 'bg-emerald-50 text-emerald-600'
                          }`}>
                            {sub.status === 'pending_review' ? '待批改' : sub.status === 'graded' ? '考核通過' : '自動批改'}
                          </span>
                        </div>
                        <p className="text-[11px] text-gray-400 font-semibold">
                          課程模組：<b>{sub.moduleTitle}</b>  • 提交時間：{new Date(sub.submittedAt).toLocaleString()}
                        </p>
                      </div>

                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <span className="text-sm font-black text-brand-teal block">
                            {sub.score || 0} / 100 分
                          </span>
                        </div>
                        <button
                          onClick={() => handleOpenGrading(sub)}
                          className="px-4 py-2 bg-brand-blue text-white rounded-xl text-xs font-black hover:bg-brand-blue/90 shadow-md shadow-brand-blue/15 transition-all"
                        >
                          審查並給分
                        </button>
                        <button
                          onClick={() => handleDeleteSubmission(sub.id, sub.traineeName)}
                          className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-xl transition-all"
                          title="刪除此筆填答紀錄"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ==================== TAB 4: TUTOR AUDITS & PROGRESS ==================== */}
          {activeTab === 'progress' && canManage && (
            <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border p-6 md:p-8 space-y-6">
              <div className="border-b pb-4 dark:border-dark-border flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <div>
                  <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
                    <span>📈 實習與常規導師培訓考核總表</span>
                  </h3>
                  <p className="text-xs text-gray-400 font-bold">
                    追蹤全校所有導師與實習夥伴之專屬課程、合規認證測驗之完成進度與得分明細。
                  </p>
                </div>
              </div>

              {/* Filtering Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-gray-50/55 dark:bg-dark-bg/25 p-4 rounded-2xl border dark:border-dark-border">
                {/* Search */}
                <div>
                  <label className="text-[10px] font-black text-gray-405 block mb-1">搜尋成員名稱</label>
                  <input
                    type="text"
                    value={progressSearch}
                    onChange={(e) => setProgressSearch(e.target.value)}
                    placeholder="請輸入導師姓名..."
                    className="w-full px-3 py-1.5 bg-white border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                  />
                </div>

                {/* Branch */}
                <div>
                  <label className="text-[10px] font-black text-gray-405 block mb-1">篩選所屬分校</label>
                  <select
                    value={isMaster ? progressBranchFilter : user.branchId || ''}
                    disabled={!isMaster}
                    onChange={(e) => setProgressBranchFilter(e.target.value)}
                    className="w-full px-3 py-1.5 bg-white border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200 disabled:opacity-75 disabled:bg-gray-100 dark:disabled:bg-dark-bg/60"
                  >
                    {isMaster && <option value="">所有分校</option>}
                    {branches
                      .filter(b => isMaster || b.id === user.branchId)
                      .map(b => (
                        <option key={b.id} value={b.id}>{b.name}</option>
                      ))
                    }
                  </select>
                </div>

                {/* Role */}
                <div>
                  <label className="text-[10px] font-black text-gray-405 block mb-1">篩選職務角色</label>
                  <select
                    value={progressRoleFilter}
                    onChange={(e) => setProgressRoleFilter(e.target.value)}
                    className="w-full px-3 py-1.5 bg-white border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                  >
                    <option value="">所有身份</option>
                    <option value={UserRole.TUTOR}>常規導師 (Tutor)</option>
                    <option value={UserRole.TRAINEE}>實習導師 (Trainee)</option>
                    <option value={UserRole.ADMIN}>系統管理員 (Admin)</option>
                  </select>
                </div>
              </div>

              {filteredProgressUsers.length === 0 ? (
                <div className="p-12 text-center text-gray-400 text-xs font-bold">
                  🍃 查無任何符合篩選條件的導師或學員夥伴。
                </div>
              ) : (
                <div className="space-y-4">
                  {filteredProgressUsers.map(usr => {
                    const stats = getUserStats(usr.id, usr.role, usr.branchId || '');
                    const bName = branches.find(b => b.id === usr.branchId)?.name || '未配置分校';
                    
                    return (
                      <div 
                        key={usr.id} 
                        className="p-5 bg-white dark:bg-dark-card border dark:border-dark-border rounded-3xl hover:border-brand-teal/40 dark:hover:border-brand-teal/40 shadow-xs hover:shadow-md transition-all flex flex-col md:flex-row justify-between items-start md:items-center gap-4"
                      >
                        {/* Member Details */}
                        <div className="space-y-1.5 w-full md:w-1/4">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black text-gray-900 dark:text-gray-100">
                              🧑‍🏫 {usr.fullName || usr.username}
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[8px] font-black tracking-wider uppercase ${
                              usr.role === UserRole.TUTOR 
                                ? 'bg-brand-blue/10 text-brand-blue' 
                                : usr.role === UserRole.TRAINEE 
                                ? 'bg-purple-100 text-purple-700 dark:bg-purple-950/40 dark:text-purple-400' 
                                : 'bg-gray-100 text-gray-600'
                            }`}>
                              {usr.role === UserRole.TUTOR ? '常規導師' : usr.role === UserRole.TRAINEE ? '實習導師' : '管理員'}
                            </span>
                          </div>
                          <p className="text-[10px] text-gray-400 font-bold flex items-center gap-1">
                            <span>所屬分校：<b>{bName}</b></span>
                            <span>•</span>
                            <span>帳號：@{usr.username}</span>
                          </p>
                        </div>

                        {/* Progress Bar & Rate Container */}
                        <div className="flex-1 w-full space-y-1.5">
                          <div className="flex justify-between items-center text-[10px] font-black text-gray-405">
                            <span>合規項目訓練完成率</span>
                            <span className="text-brand-teal font-black text-[11px]">
                              {stats.percentage}% ({stats.completedCount} / {stats.totalCount} 項)
                            </span>
                          </div>
                          
                          {/* Progress Line */}
                          <div className="w-full h-3 bg-gray-100 dark:bg-dark-bg/60 rounded-full overflow-hidden border dark:border-dark-border relative estimation-bar">
                            <div 
                              className="h-full bg-linear-to-r from-brand-teal to-brand-blue rounded-full transition-all duration-500"
                              style={{ width: `${stats.percentage}%` }}
                            />
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="shrink-0 w-full md:w-auto text-right">
                          <button
                            onClick={() => setSelectedProfileUser(usr)}
                            className="w-full md:w-auto px-4 py-2 bg-brand-teal/5 hover:bg-brand-teal/10 text-brand-teal dark:text-brand-teal rounded-xl text-xs font-black transition-all border border-brand-teal/15 shadow-xs flex items-center justify-center gap-1"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>詳細檔案與戰績</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

        </>
      )}

      {/* ==================== MODAL A: CREATE/EDIT MODULE ==================== */}
      {isModuleModalOpen && canManage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <form onSubmit={handleSaveModule} className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border p-6 max-w-md w-full space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                <BookOpen className="w-5 h-5 text-brand-teal" />
                <span>{editingModule ? '修訂培訓模組' : '建置新培訓模組'}</span>
              </h3>
              <button 
                type="button" 
                onClick={() => setIsModuleModalOpen(false)}
                className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">培訓單元名稱 (課程主題)*</label>
                <input 
                  type="text" 
                  value={moduleForm.title}
                  onChange={(e) => setModuleForm({ ...moduleForm, title: e.target.value })}
                  placeholder="例如: Scratch 基礎觀念與常規教學指引..."
                  className="w-full px-3 py-2 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">Google Drive 雲端影片共享網址 (支援多條影片，一列填寫一條)</label>
                <textarea 
                  rows={3}
                  value={moduleForm.videoUrl}
                  onChange={(e) => setModuleForm({ ...moduleForm, videoUrl: e.target.value })}
                  placeholder="支援輸入單個或多個影片連結，每行寫入一條。例如：&#10;https://drive.google.com/file/d/xxxx1/view&#10;https://drive.google.com/file/d/xxxx2/view"
                  className="w-full px-3 py-2 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                />
              </div>

              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">單元描述或學習大綱要點</label>
                <textarea 
                  rows={3}
                  value={moduleForm.description}
                  onChange={(e) => setModuleForm({ ...moduleForm, description: e.target.value })}
                  placeholder="請在此鍵入本培訓的大綱，以便實習導師掌握重點..."
                  className="w-full px-3 py-2 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                />
              </div>

              {/* 指定開放角色 (用戶組/角色角色限制) */}
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
                  指定開放身份組 (預設全不勾選代表「全部身份皆可存取」)
                </label>
                <div className="grid grid-cols-2 gap-2 p-3 bg-gray-50 dark:bg-dark-bg/40 border dark:border-dark-border rounded-xl">
                  {[
                    { id: 'master', label: '總督導 (Master)' },
                    { id: 'admin', label: '系統管理員 (Admin)' },
                    { id: 'tutor', label: '常規導師 (Tutor)' },
                    { id: 'trainee', label: '實習導師 (Trainee)' },
                  ].map(r => {
                    const checked = moduleForm.allowedRoles?.includes(r.id);
                    return (
                      <label key={r.id} className="flex items-center gap-1.5 cursor-pointer text-xs font-bold text-gray-700 dark:text-gray-300">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const current = moduleForm.allowedRoles || [];
                            const next = checked 
                              ? current.filter(x => x !== r.id)
                              : [...current, r.id];
                            setModuleForm({ ...moduleForm, allowedRoles: next });
                          }}
                          className="rounded border-gray-300 text-brand-teal focus:ring-brand-teal w-3.5 h-3.5"
                        />
                        <span>{r.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 指定開放分校 */}
              {branches && branches.length > 0 && (
                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
                    指定限制分校 (預設全不勾選代表「全部校區皆可存取」)
                  </label>
                  <div className="max-h-[110px] overflow-y-auto p-3 bg-gray-50 dark:bg-dark-bg/40 border dark:border-dark-border rounded-xl space-y-1.5">
                    {branches.map(b => {
                      const checked = moduleForm.allowedBranches?.includes(b.id);
                      return (
                        <label key={b.id} className="flex items-center gap-1.5 cursor-pointer text-xs font-bold text-gray-700 dark:text-gray-300 w-full">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              const current = moduleForm.allowedBranches || [];
                              const next = checked
                                ? current.filter(x => x !== b.id)
                                : [...current, b.id];
                              setModuleForm({ ...moduleForm, allowedBranches: next });
                            }}
                            className="rounded border-gray-300 text-brand-teal focus:ring-brand-teal w-3.5 h-3.5"
                          />
                          <span>{b.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsModuleModalOpen(false)}
                className="px-4 py-2 bg-gray-100 text-gray-600 hover:bg-gray-250 rounded-xl text-xs font-black transition-all"
              >
                關閉
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-brand-teal text-white rounded-xl text-xs font-black hover:bg-brand-teal/90 transition-all shadow-md shadow-brand-teal/15"
              >
                儲存發布
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== MODAL B: CREATE/EDIT QUESTION ==================== */}
      {isQuestionModalOpen && canManage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <form onSubmit={handleSaveQuestion} className="bg-white dark:bg-dark-card rounded-3xl border dark:border-dark-border p-6 max-w-lg w-full space-y-4 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                <FileText className="w-5 h-5 text-brand-blue" />
                <span>{editingQuestion ? '編輯測驗題目' : '建置新題庫題目'}</span>
              </h3>
              <button 
                type="button" 
                onClick={() => setIsQuestionModalOpen(false)}
                className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">題目類型 (Type)</label>
                <div className="grid grid-cols-4 gap-2">
                  {[
                    { id: 'mc', label: '單選題' },
                    { id: 'fill', label: '填空題' },
                    { id: 'matching', label: '配對題' },
                    { id: 'short', label: '簡答題' }
                  ].map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setQuestionForm({ ...questionForm, type: item.id as any })}
                      className={`py-2 px-1 rounded-xl border text-center text-xs font-black transition-all ${
                        questionForm.type === item.id 
                          ? 'border-brand-blue bg-brand-blue/10 text-brand-blue font-black'
                          : 'border-gray-200 dark:border-dark-border text-gray-500 hover:bg-gray-50'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">題目描述內容 (問題主體)*</label>
                <input 
                  type="text" 
                  value={questionForm.questionText}
                  onChange={(e) => setQuestionForm({ ...questionForm, questionText: e.target.value })}
                  placeholder="例如: 請問 Scratch 控制流程中，無窮重複運算的積木位置在哪裡？"
                  className="w-full px-3 py-2 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">題目附帶圖片 (支援拖放上傳 / ImgBB 託管)</label>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Option A: Direct Input */}
                  <div className="space-y-1">
                    <span className="text-[9px] text-gray-400 font-bold block">1. 貼上現有圖片連結</span>
                    <input 
                      type="text" 
                      value={questionForm.imageUrl}
                      onChange={(e) => setQuestionForm({ ...questionForm, imageUrl: e.target.value })}
                      placeholder="例如: https://i.ibb.co/... 圖片 URL"
                      className="w-full px-3 py-2.5 bg-gray-50 border dark:border-dark-border dark:bg-dark-bg rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                    />
                  </div>

                  {/* Option B: Local File upload via ImgBB */}
                  <div className="space-y-1">
                    <span className="text-[9px] text-gray-400 font-bold block">2. 上傳本機圖片檔至 ImgBB</span>
                    <div 
                      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                      onDrop={async (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const file = e.dataTransfer.files?.[0];
                        if (file) await handleImgBBUpload(file);
                      }}
                      className="relative border-2 border-dashed border-gray-200 dark:border-dark-border hover:border-brand-teal/50 dark:hover:border-brand-teal/50 rounded-xl p-3 flex flex-col items-center justify-center cursor-pointer transition-colors text-center bg-gray-50/50 dark:bg-dark-bg/10 min-h-[70px]"
                      onClick={() => document.getElementById('imgbb_file_input')?.click()}
                    >
                      <input 
                        type="file" 
                        id="imgbb_file_input"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (file) await handleImgBBUpload(file);
                        }}
                      />
                      {isUploadingImg ? (
                        <div className="flex flex-col items-center gap-1.5">
                          <span className="w-4 h-4 border-2 border-brand-teal border-t-transparent rounded-full animate-spin"></span>
                          <span className="text-[9px] font-bold text-gray-500">{uploadProgress || '正在上傳至 ImgBB...'}</span>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-1">
                          <ImageIcon className="w-4 h-4 text-gray-400" />
                          <span className="text-[9px] font-bold text-gray-500">拖放圖片或點選此處上傳</span>
                          <span className="text-[8px] text-gray-400">自動由 ImgBB 託管，免去手動拼貼網址</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Preview of selected/uploaded image */}
                {questionForm.imageUrl && (
                  <div className="relative mt-2 p-1.5 border dark:border-dark-border bg-gray-50 dark:bg-dark-bg rounded-xl max-w-sm overflow-hidden flex items-center gap-3">
                    <img 
                      src={questionForm.imageUrl} 
                      alt="預覽圖片" 
                      className="w-12 h-12 object-cover rounded-lg border dark:border-dark-border shrink-0" 
                      referrerPolicy="no-referrer"
                    />
                    <div className="flex-1 min-w-0 pr-8">
                      <p className="text-[9px] font-black text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                        <CheckCircle className="w-3 h-3" /> 圖片載入預覽成功
                      </p>
                      <p className="text-[8px] text-gray-400 truncate font-mono">{questionForm.imageUrl}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQuestionForm({ ...questionForm, imageUrl: '' })}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-rose-500 transition-colors"
                      title="清除圖片"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Manual Grading Toggle Option */}
              {questionForm.type !== 'short' && (
                <div className="p-3 bg-amber-500/5 hover:bg-amber-500/10 border border-amber-500/10 rounded-2xl flex items-center justify-between gap-3 transition-colors">
                  <div className="space-y-0.5">
                    <label className="text-[10px] font-black text-gray-800 dark:text-gray-200 flex items-center gap-1">
                      <Award className="w-3.5 h-3.5 text-amber-500" />
                      <span>設定為「需主考官/Master 批改」</span>
                    </label>
                    <span className="text-[9px] text-gray-400 font-semibold block leading-tight">
                      啟用後，答題完後系統會改用「待批改」狀態，需 Master 審核。
                    </span>
                  </div>
                  <input 
                    type="checkbox"
                    id="chk_manual_grading"
                    checked={questionForm.requiresManualGrading}
                    onChange={(e) => setQuestionForm({ ...questionForm, requiresManualGrading: e.target.checked })}
                    className="w-4.5 h-4.5 rounded text-brand-teal focus:ring-brand-teal cursor-pointer"
                  />
                </div>
              )}

              {/* MC FORM CHOICES & CORRECT CHOSEN */}
              {questionForm.type === 'mc' && (
                <div className="p-4 bg-gray-50 dark:bg-dark-bg/40 border rounded-2xl space-y-3">
                  <div>
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">設定單選題的選項 (每行一個)</label>
                    <textarea 
                      rows={3}
                      value={questionForm.choicesText}
                      onChange={(e) => setQuestionForm({ ...questionForm, choicesText: e.target.value })}
                      placeholder="選項 A&#10;選項 B&#10;選項 C"
                      className="w-full px-3 py-2 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">正確選項文字答案內容 (必須與上述選項之一吻合)</label>
                    <input 
                      type="text" 
                      value={questionForm.fillAnswersText}
                      onChange={(e) => setQuestionForm({ ...questionForm, fillAnswersText: e.target.value })}
                      placeholder="例如: 選項 A"
                      className="w-full px-3 py-2 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                    />
                  </div>
                </div>
              )}

              {/* FILL FORM CORRECT ANSWER */}
              {questionForm.type === 'fill' && (
                <div className="p-4 bg-gray-50 dark:bg-dark-bg/40 border rounded-2xl space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">正確填空答案 (多個允許的答案用英文逗號對接，不分大小寫)</label>
                  <input 
                    type="text" 
                    value={questionForm.fillAnswersText}
                    onChange={(e) => setQuestionForm({ ...questionForm, fillAnswersText: e.target.value })}
                    placeholder="例如: 變數, variable"
                    className="w-full px-3 py-2 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                  />
                </div>
              )}

              {/* MATCHING FORM */}
              {questionForm.type === 'matching' && (
                <div className="p-4 bg-gray-50 dark:bg-dark-bg/40 border rounded-2xl space-y-3">
                  <div>
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">配對清單定義 (格式: 左邊內容 : 右邊正確關聯，每行一對)</label>
                    <textarea 
                      rows={3}
                      value={questionForm.matchingText}
                      onChange={(e) => setQuestionForm({ ...questionForm, matchingText: e.target.value })}
                      placeholder="綠旗積木 : 事件&#10;重複積木 : 控制&#10;加號積木 : 運算"
                      className="w-full px-3 py-2 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                    />
                    <span className="text-[9px] text-gray-400 leading-snug">
                      系統會自動打亂右邊的配對選項，由實習導師自行利用下拉選單將其匹配。
                    </span>
                  </div>
                </div>
              )}

              {/* SHORT RESPONSE MANUAL RUBRIC */}
              {questionForm.type === 'short' && (
                <div className="p-4 bg-gray-50 dark:bg-dark-bg/40 border rounded-2xl space-y-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block">主考評比參考指引 / 參考答案 (供 Master 閱卷時輔佐參考)</label>
                  <textarea 
                    rows={3}
                    value={questionForm.shortAnswerRubric}
                    onChange={(e) => setQuestionForm({ ...questionForm, shortAnswerRubric: e.target.value })}
                    placeholder="例如: 本題需要提到 Scratch 重複執行與事件監聽的順序結構..."
                    className="w-full px-2 py-1.5 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsQuestionModalOpen(false)}
                className="px-4 py-2 bg-gray-100 text-gray-600 hover:bg-gray-250 rounded-xl text-xs font-black transition-all"
              >
                關閉
              </button>
              <button
                type="submit"
                className="px-5 py-2 bg-brand-blue text-white rounded-xl text-xs font-black hover:bg-brand-blue/90 transition-all shadow-md shadow-brand-blue/15"
              >
                發布問題
              </button>
            </div>
          </form>
        </div>
      )}
      {gradingSubmission && (canManage || gradingSubmission.userId === user.id) && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-fade-in">
          <div className="bg-white dark:bg-dark-card rounded-3xl border-2 dark:border-dark-border p-6 max-w-2xl w-full space-y-4 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3 dark:border-dark-border">
              <h3 className="text-sm font-black text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
                <Award className="w-5 h-5 text-brand-pink" />
                <span>{canManage ? "評量考核與手動批改" : "考核答案卷核查明細"}</span>
              </h3>
              <button 
                type="button" 
                onClick={() => setGradingSubmission(null)}
                className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Answer Inspecting */}
            <div className="space-y-4">
              <div className="flex justify-between items-center bg-gray-50 dark:bg-dark-bg/60 p-3 rounded-xl border dark:border-dark-border">
                <span className="text-xs text-gray-600 dark:text-gray-300 font-bold">
                  考核學員：<b>{users.find(u => u.id === gradingSubmission.userId)?.fullName || '實習導師'}</b>  • 模組：<b>{modules.find(m => m.id === gradingSubmission.moduleId)?.title}</b>
                </span>
                <span className="text-[11px] text-gray-400 font-semibold">{new Date(gradingSubmission.submittedAt).toLocaleDateString()}</span>
              </div>

              {/* List answers */}
              <div className="space-y-4 max-h-[45vh] overflow-y-auto pr-2">
                {(() => {
                  const moduleQs = questions.filter(q => q.moduleId === gradingSubmission.moduleId)
                    .sort((a,b) => (a.sortOrder || 0) - (b.sortOrder || 0));
                  let studentAnswerMap: Record<string, string> = {};
                  try {
                    studentAnswerMap = JSON.parse(gradingSubmission.answers || '{}');
                  } catch {
                    studentAnswerMap = {};
                  }

                  return moduleQs.map((q, idx) => {
                    const ans = studentAnswerMap[q.id] || '';
                    let isAutoCorrect = false;
                    const needsManual = q.type === 'short' || q.requiresManualGrading;
                    if (q.type !== 'short') {
                      isAutoCorrect = checkTraineeAnswer(q, ans);
                    }

                    return (
                      <div key={q.id} className="p-4 bg-gray-50/40 dark:bg-dark-bg/20 rounded-xl border border-gray-200 dark:border-dark-border space-y-2 text-xs font-semibold text-gray-800 dark:text-gray-200">
                        <div className="flex justify-between gap-2">
                          <span className="font-black text-gray-900 dark:text-gray-100">Q{idx + 1}. {q.questionText}</span>
                          <span className={`text-[10px] uppercase font-bold shrink-0 ${needsManual ? 'text-amber-500 bg-amber-50 dark:bg-amber-950/20 px-2 rounded-lg' : isAutoCorrect ? 'text-emerald-500' : 'text-red-500'}`}>
                            {needsManual ? '需手動審查' : isAutoCorrect ? '✓ 自動答對' : '✗ 自動答錯'}
                          </span>
                        </div>

                        {q.imageUrl && (
                          <div className="max-w-md border rounded-lg overflow-hidden my-1 bg-gray-50 dark:bg-dark-bg/40 shadow-sm p-1">
                            <UploadCcImage src={q.imageUrl} alt="題目配圖" className="h-[200px]" />
                          </div>
                        )}

                        <div className="pl-4 border-l-2 dark:border-dark-border space-y-1 bg-white dark:bg-dark-bg/60 p-3 rounded-lg mt-1 text-[11px] font-medium text-gray-600 dark:text-gray-300">
                          {q.type === 'matching' ? (
                            <div>
                              <p className="font-extrabold text-gray-700 dark:text-gray-200">實際配對答案：</p>
                              {(() => {
                                try {
                                  let userMap: Record<string, string> = {};
                                  try { userMap = JSON.parse(ans); } catch { userMap = {}; }
                                  const correctMap = JSON.parse(q.correctAnswer || '{}');
                                  return Object.keys(correctMap).map(k => (
                                    <div key={k} className="flex gap-2 text-[10px]">
                                      <span><b>{k}</b> 對接 <i>{userMap[k] || '未作答'}</i></span>
                                      <span className={userMap[k] === correctMap[k] ? 'text-emerald-500' : 'text-rose-500'}>
                                        (正確解答: {correctMap[k]})
                                      </span>
                                    </div>
                                  ));
                                } catch {
                                  return <span>解讀數據失敗</span>;
                                }
                              })()}
                            </div>
                          ) : (
                            <>
                              <p>學員回答：<b className="text-gray-800 dark:text-gray-100">{ans || '(空)'}</b></p>
                              <p className="text-[10px] text-gray-400 mt-1">
                                {q.type === 'mc' && `參考解答: ${q.correctAnswer}`}
                                {q.type === 'fill' && `參考解答: ${q.correctAnswer}`}
                                {q.type === 'short' && `評分參考標準: ${q.correctAnswer}`}
                              </p>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>

              {/* Form to submit final custom score / view comments */}
              <div className="p-4 bg-brand-pink/5 border border-brand-pink/10 rounded-2xl space-y-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="space-y-0.5">
                    <label className="text-[10px] font-black text-gray-400 uppercase block">綜合評估 最終得分數 (0 - 100 分)*</label>
                    <span className="text-[10px] text-gray-400 font-bold block leading-tight">
                      {canManage ? "手動核查所有題目(包含簡答)後，給予學員該培訓最後的得分數。" : "主考校長或系統經人工批改審核後，所給予您的最終百分制考核實力分數。"}
                    </span>
                  </div>
                  {canManage ? (
                    <input 
                      type="number"
                      min={0}
                      max={100}
                      value={manualGrades['final'] || 0}
                      onChange={(e) => setManualGrades({ 'final': Math.min(100, Math.max(0, parseInt(e.target.value) || 0)) })}
                      className="w-24 px-3 py-2 bg-white dark:bg-dark-bg border border-gray-200 dark:border-dark-border rounded-xl text-xs font-black outline-none text-gray-800 dark:text-gray-200 text-center focus:border-brand-pink"
                    />
                  ) : (
                    <span className="text-sm font-black text-brand-teal bg-white dark:bg-dark-bg border px-4 py-2 rounded-xl">
                      {gradingSubmission.score ?? 0} 分
                    </span>
                  )}
                </div>

                <div>
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">對該學員回答的回饋/評語</label>
                  {canManage ? (
                    <textarea 
                      rows={2}
                      value={gradingComment}
                      onChange={(e) => setGradingComment(e.target.value)}
                      placeholder="請在此輸入給予該實習學員的改進建議或通過評語..."
                      className="w-full px-3 py-2 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-semibold outline-none text-gray-800 dark:text-gray-200"
                    />
                  ) : (
                    <p className="p-3 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-xl text-[11px] font-semibold text-gray-700 dark:text-gray-300 min-h-12 leading-relaxed">
                      💬 {gradingSubmission.notes || "主考官暫無撰寫文字評語與補充建議。"}
                    </p>
                  )}
                </div>
              </div>

            </div>

            <div className="flex justify-end gap-2 pt-2 border-t dark:border-dark-border">
              <button
                type="button"
                onClick={() => setGradingSubmission(null)}
                className="px-4 py-2 bg-gray-100 text-gray-600 hover:bg-gray-255 dark:bg-dark-bg dark:text-gray-300 rounded-xl text-xs font-black transition-all"
              >
                關閉
              </button>
              {canManage && (
                <button
                  onClick={handleSaveGrading}
                  className="px-5 py-2 bg-brand-pink text-white rounded-xl text-xs font-black hover:bg-brand-pink/90 transition-all shadow-md shadow-brand-pink/15"
                >
                  送出成績與評語
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* ==================== SELECTED USER PROGRESS PROFILE MODAL ==================== */}
      {selectedProfileUser && (isMaster || selectedProfileUser.id === user.id || selectedProfileUser.branchId === user.branchId) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white dark:bg-dark-card rounded-[2.5rem] border-2 dark:border-dark-border p-6 md:p-8 max-w-2xl w-full space-y-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-center justify-between border-b pb-4 dark:border-dark-border">
              <div className="space-y-1">
                <span className="text-[10px] font-black text-brand-teal uppercase tracking-wider block">
                  🛡️ 培訓歷程與認證檔案 (Trainee Audit Profile)
                </span>
                <h3 className="text-base font-black text-gray-900 dark:text-gray-100 flex items-center gap-2">
                  <span>🧑‍🏫 {selectedProfileUser.fullName || selectedProfileUser.username} 的詳細歷程</span>
                </h3>
              </div>
              <button 
                type="button" 
                onClick={() => setSelectedProfileUser(null)}
                className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-full transition-all"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Profile Meta Cards */}
            {(() => {
              const stats = getUserStats(selectedProfileUser.id, selectedProfileUser.role, selectedProfileUser.branchId || '');
              const bName = branches.find(b => b.id === selectedProfileUser.branchId)?.name || '未配置分校';
              
              return (
                <div className="space-y-6">
                  {/* Stats Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-gray-50/50 dark:bg-dark-bg/25 p-5 rounded-2xl border dark:border-dark-border">
                    <div className="space-y-1">
                      <span className="text-[10px] font-black text-gray-400 uppercase animate-pulse">帳號資訊 與 職務校區</span>
                      <p className="text-xs text-gray-800 dark:text-gray-200 font-bold">
                        職稱角色：<span className="text-brand-blue">{selectedProfileUser.role === UserRole.TUTOR ? '常規導師 (Tutor)' : selectedProfileUser.role === UserRole.TRAINEE ? '實習導師 (Trainee)' : '系統管理員'}</span>
                      </p>
                      <p className="text-[11px] text-gray-500 font-semibold">
                        代表校區：<b>{bName}</b>  • 帳號：@{selectedProfileUser.username}
                      </p>
                    </div>

                    <div className="space-y-1">
                      <span className="text-[10px] font-black text-gray-400 uppercase animate-pulse">學校合規認證進度率</span>
                      <p className="text-xs text-gray-800 dark:text-gray-200 font-black">
                        考核通過：<span className="text-brand-teal font-black">{stats.percentage}%</span> ({stats.completedCount} / {stats.totalCount} 項)
                      </p>
                      {/* Progress Line */}
                      <div className="w-full h-2.5 bg-gray-200 dark:bg-dark-bg/60 rounded-full overflow-hidden mt-1 relative estimation-bar border dark:border-dark-border">
                        <div 
                          className="h-full bg-linear-to-r from-brand-teal to-brand-blue rounded-full transition-all duration-300"
                          style={{ width: `${stats.percentage}%` }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Course / Module List Detail */}
                  <div className="space-y-3">
                    <h4 className="text-xs font-black text-gray-900 dark:text-gray-200 uppercase tracking-wider">
                      📚 所屬可存取培訓模組填答狀態 (Access Modules Status)
                    </h4>
                    
                    {stats.details.length === 0 ? (
                      <p className="text-xs text-gray-400 font-bold p-6 text-center bg-gray-50 dark:bg-dark-bg/20 rounded-xl">
                        目前該人員在此配置下（身份/校區）暫無任何可存取的培訓單元。
                      </p>
                    ) : (
                      <div className="space-y-3 max-h-[38vh] overflow-y-auto pr-2">
                        {stats.details.map(d => {
                          const hasSub = d.hasSubmission;
                          const sub = d.submission;
                          
                          // Determine status display beautifully
                          let statusLabel = '未開始填寫 ⏳';
                          let statusStyle = 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400';
                          let scoreDisplay = '';
                          
                          if (hasSub && sub) {
                            if (sub.status === 'pending_review') {
                              statusLabel = '已提交，待批改 ⏳';
                              statusStyle = 'bg-amber-50 text-amber-600 dark:bg-amber-950/20 dark:text-amber-400 border border-amber-200 dark:border-amber-800';
                              scoreDisplay = `${sub.score ?? 0} / 100 分`;
                            } else {
                              const isFailed = (sub.score ?? 0) < 100;
                              if (sub.status === 'completed') {
                                statusLabel = isFailed ? '未達標：不合格 ❌' : '自動批改：合格 🎉';
                              } else {
                                statusLabel = isFailed ? '人工複核：未達標 ❌' : '審查認證：合格 🎉';
                              }
                              statusStyle = isFailed
                                ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/20 dark:text-rose-400 border border-rose-200 dark:border-rose-800'
                                : 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800';
                              scoreDisplay = `${sub.score ?? 0} / 100 分`;
                            }
                          }

                          return hasSub && sub ? (
                            <button 
                              type="button"
                              key={d.module.id} 
                              onClick={() => handleOpenGrading(sub)}
                              className="p-4 bg-white dark:bg-dark-bg border dark:border-dark-border rounded-2xl hover:border-brand-pink/40 hover:bg-brand-pink/[0.02] dark:hover:bg-brand-pink/[0.03] hover:shadow-sm transition-all space-y-2.5 text-left w-full cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-pink/20 block group"
                            >
                              <div className="flex flex-col sm:flex-row justify-between items-start gap-2 border-b dark:border-dark-border pb-2">
                                <div className="space-y-0.5">
                                  <h5 className="text-xs font-black text-gray-900 dark:text-gray-100 group-hover:text-brand-pink transition-colors flex items-center gap-1">
                                    <span>📚 {d.module.title}</span>
                                    <span className="text-[10px] text-gray-400 group-hover:text-brand-pink/70 transition-colors">🔍 點擊看答卷與批改</span>
                                  </h5>
                                  {d.module.videoUrl && (
                                    <span className="text-[9px] text-brand-pink font-semibold">🎬 包含培訓影片</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 self-stretch sm:self-auto justify-between sm:justify-start">
                                  <span className={`px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-wider ${statusStyle}`}>
                                    {statusLabel}
                                  </span>
                                  {scoreDisplay && (
                                    <span className="text-xs font-black text-brand-teal">{scoreDisplay}</span>
                                  )}
                                </div>
                              </div>

                              {/* Review notes and detailed submit feedback */}
                              <div className="space-y-1.5">
                                <div className="flex justify-between text-[9px] text-gray-400 font-semibold">
                                  <span>提交時間：{new Date(sub.submittedAt).toLocaleString()}</span>
                                  <span>狀態代碼：{sub.status}</span>
                                </div>
                                
                                {/* Render comments if any */}
                                {sub.notes && (
                                  <div className="p-2.5 bg-gray-50/80 dark:bg-dark-bg/60 rounded-xl border dark:border-dark-border text-[11px] text-gray-600 dark:text-gray-300 leading-relaxed font-semibold">
                                    💬 <span className="text-brand-pink font-black text-[10px] mr-1">教長評語及回饋：</span>
                                    {sub.notes}
                                  </div>
                                )}
                              </div>
                            </button>
                          ) : (
                            <div 
                              key={d.module.id} 
                              className="p-4 bg-white dark:bg-dark-bg border border-dashed dark:border-dark-border rounded-2xl space-y-2.5 text-left w-full block opacity-60"
                            >
                              <div className="flex flex-col sm:flex-row justify-between items-start gap-2 pb-2">
                                <div className="space-y-0.5">
                                  <h5 className="text-xs font-black text-gray-500 dark:text-gray-400">
                                    📚 {d.module.title}
                                  </h5>
                                  {d.module.videoUrl && (
                                    <span className="text-[9px] text-gray-450 font-semibold">🎬 包含培訓影片</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 self-stretch sm:self-auto justify-between sm:justify-start">
                                  <span className={`px-2 py-0.5 rounded text-[8px] font-black uppercase tracking-wider ${statusStyle}`}>
                                    {statusLabel}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            <div className="flex justify-end pt-2 border-t dark:border-dark-border">
              <button
                type="button"
                onClick={() => setSelectedProfileUser(null)}
                className="px-5 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-dark-bg text-gray-600 dark:text-gray-300 rounded-xl text-xs font-black transition-all"
              >
                關閉檔案
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
