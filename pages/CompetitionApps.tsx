
import React, { useState, useMemo } from 'react';
import { 
  Trophy, 
  Plus, 
  Trash2, 
  Search, 
  Calendar, 
  DollarSign, 
  Users, 
  Send, 
  Hash,
  History,
  Clock,
  ClipboardList,
  PlusCircle,
  FileText,
  UserCheck,
  CreditCard,
  ChevronRight,
  AlertTriangle,
  Layers,
  CheckCircle2,
  Filter,
  X,
  Type,
  List,
  CalendarDays,
  Download,
  Edit3,
  Timer,
  Radio,
  Archive,
  ArchiveRestore,
  RotateCcw,
  Copy,
  ArrowDownUp,
  Shuffle,
  Share2,
  Info,
  Sparkles,
  Check,
  CheckSquare,
  Square,
  RefreshCw,
  Loader2,
  Wrench
} from 'lucide-react';
import { Branch, User, Competition, CompetitionRegistration, UserRole, CompetitionField, CompetitionFieldType } from '../types';
import { CustomSelect, CustomDatePicker, CustomDateTimePicker } from '../components/UI';
import { supabase, handleSupabaseError, getNowTimestamp, toDBRecord, mapCompetition, parseDateTimeToTimestamp } from '../supabase';

interface CompetitionAppsProps {
  branch: Branch;
  user: User;
  notify: (msg: string, type?: 'success' | 'error' | 'info') => void;
  showModal: (config: any) => void;
  branches: Branch[];
  competitions: Competition[];
  setCompetitions: React.Dispatch<React.SetStateAction<Competition[]>>;
  registrations: CompetitionRegistration[];
  setRegistrations: React.Dispatch<React.SetStateAction<CompetitionRegistration[]>>;
  isRealtimeActive?: boolean;
}

const parseDateString = (str: string) => {
  if (!str) return new Date(0);
  if (str.includes('-')) {
    const d = new Date(str);
    return isNaN(d.getTime()) ? new Date(0) : d;
  }
  const datePart = str.split(' ')[0];
  const parts = datePart.split('/');
  if (parts.length === 3) {
    const d = parseInt(parts[0]);
    const m = parseInt(parts[1]);
    const y = parseInt(parts[2]);
    return new Date(y, m - 1, d);
  }
  return new Date(0);
};

const formatDateDMY = (str: string) => {
  if (!str) return '---';
  const d = parseDateString(str);
  if (d.getTime() === 0) return str.split(' ')[0] || str;
  const day = d.getDate().toString().padStart(2, '0');
  const month = (d.getMonth() + 1).toString().padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

// --- 雙向/群組共用比賽 ID 解析函式 ---
// 當 A 與 B, C, D, E 共用時，B、C、D、E 彼此之間及與 A 均自動屬於同一個「共用編號群組」
export const getConnectedSharedCompetitionIds = (targetComp: Competition, allComps: Competition[]): string[] => {
  if (!targetComp) return [];
  
  // 檢查該比賽是否直接啟用共用，或被任何其他比賽列入共享清單
  const isDirectlyShared = !!targetComp.isShared;
  const isReferencedByOthers = allComps.some(c => c.id !== targetComp.id && c.isShared && c.sharedCompetitionIds?.includes(targetComp.id));

  if (!isDirectlyShared && !isReferencedByOthers) {
    return [targetComp.id];
  }

  const group = new Set<string>([targetComp.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of allComps) {
      if (group.has(c.id)) {
        // c 已在群組中，將 c 指向的所有比賽加入群組
        if (c.sharedCompetitionIds && c.sharedCompetitionIds.length > 0) {
          for (const sid of c.sharedCompetitionIds) {
            if (!group.has(sid)) {
              group.add(sid);
              changed = true;
            }
          }
        }
      } else {
        // c 尚未在群組中，但若 c 開啟了共用且其共享名單包含群組中的成員，或群組中已有成員指向 c
        if (c.isShared) {
          const pointsToGroup = c.sharedCompetitionIds?.some(sid => group.has(sid));
          const groupPointsToC = Array.from(group).some(gid => {
            const gc = allComps.find(item => item.id === gid);
            return gc?.sharedCompetitionIds?.includes(c.id);
          });
          if (pointsToGroup || groupPointsToC) {
            group.add(c.id);
            changed = true;
          }
        }
      }
    }
  }

  // 向後相容：未設 sharedCompetitionIds 但開啟了 isShared 的舊有比賽群
  if (targetComp.isShared && (!targetComp.sharedCompetitionIds || targetComp.sharedCompetitionIds.length === 0)) {
    allComps.forEach(c => {
      if (c.isShared && (!c.sharedCompetitionIds || c.sharedCompetitionIds.length === 0)) {
        group.add(c.id);
      }
    });
  }

  return Array.from(group);
};

const CompetitionApps: React.FC<CompetitionAppsProps> = ({ 
  branch, user, notify, showModal, branches,
  competitions, setCompetitions,
  registrations, setRegistrations,
  isRealtimeActive
}) => {
  const [activeTab, setActiveTab] = useState<'available' | 'history'>('available');
  const [selectedCompId, setSelectedCompId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('All');
  const [showArchived, setShowArchived] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<'active' | 'archived'>('active');
  const [now, setNow] = useState(new Date());

  // 每秒更新現在時間，用於倒數計時
  React.useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  // --- Master 專用：發佈比賽狀態 ---
  const [isCreating, setIsCreating] = useState(false);
  const [editingCompId, setEditingCompId] = useState<string | null>(null);
  const [duplicatingFromTitle, setDuplicatingFromTitle] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const initialCompState: Omit<Competition, 'id' | 'createdAt'> = {
    title: '',
    openDate: '',
    deadline: '',
    fee: 0,
    quota: 50,
    customFields: [],
    prefix: '',
    isShared: false,
    sharedCompetitionIds: [],
    numberingType: 'sequential'
  };

  const [newComp, setNewComp] = useState<Omit<Competition, 'id' | 'createdAt'>>(initialCompState);

  const isMaster = user.role === UserRole.MASTER;

  // --- Master 專用：多選項目並重新排序比賽編號 ---
  const [isReorderModalOpen, setIsReorderModalOpen] = useState(false);
  const [selectedReorderCompIds, setSelectedReorderCompIds] = useState<string[]>([]);
  const [reorderSearchTerm, setReorderSearchTerm] = useState('');
  const [reorderStartSeq, setReorderStartSeq] = useState<number>(1);
  const [reorderPadLength, setReorderPadLength] = useState<number>(4);
  const [shareSameNumberForSameStudent, setShareSameNumberForSameStudent] = useState<boolean>(false);
  const [reorderMode, setReorderMode] = useState<'unified' | 'perCompetition'>('unified');
  const [isExecutingReorder, setIsExecutingReorder] = useState(false);
  const [reorderProgress, setReorderProgress] = useState<{ current: number; total: number } | null>(null);

  // 輔助函式：提取該報名原有的前綴，優先使用比賽設定的官方前綴，確保與賽事一致
  const getRegistrationPrefix = (reg: CompetitionRegistration, comp?: Competition): string => {
    if (comp?.prefix && comp.prefix.trim()) {
      return comp.prefix.trim();
    }
    if (reg.competitionNumber && reg.competitionNumber.includes('-')) {
      const lastDashIdx = reg.competitionNumber.lastIndexOf('-');
      const p = reg.competitionNumber.substring(0, lastDashIdx).trim();
      if (p) return p;
    }
    return '';
  };

  // --- 前綴檢測與修復狀態 ---
  const [isPrefixCheckModalOpen, setIsPrefixCheckModalOpen] = useState(false);
  const [prefixModalSearch, setPrefixModalSearch] = useState('');
  const [prefixModalCompFilter, setPrefixModalCompFilter] = useState<string>('All');
  const [selectedAnomalyIds, setSelectedAnomalyIds] = useState<string[]>([]);
  const [customEditedNumbers, setCustomEditedNumbers] = useState<Record<string, string>>({});
  const [isExecutingPrefixRepair, setIsExecutingPrefixRepair] = useState(false);
  const [prefixRepairProgress, setPrefixRepairProgress] = useState<{ current: number; total: number } | null>(null);

  // 檢測所有報名紀錄的前綴異常清單
  const prefixAnomalies = useMemo(() => {
    // 預先對各個賽事建立已合法使用的編號集合，以防修復時產生號碼重複衝突
    const compLegitNumbersMap = new Map<string, Set<string>>();
    registrations.forEach(r => {
      const comp = competitions.find(c => c.id === r.competitionId);
      const expPrefix = (comp?.prefix || '').trim();
      const num = (r.competitionNumber || '').trim();
      if (expPrefix && num.toUpperCase().startsWith(`${expPrefix}-`.toUpperCase())) {
        if (!compLegitNumbersMap.has(r.competitionId)) {
          compLegitNumbersMap.set(r.competitionId, new Set());
        }
        compLegitNumbersMap.get(r.competitionId)!.add(num.toUpperCase());
      }
    });

    const list: {
      regId: string;
      studentName: string;
      competitionId: string;
      competitionTitle: string;
      branchName: string;
      expectedPrefix: string;
      currentNumber: string;
      currentPrefix: string;
      suggestedNumber: string;
      status: string;
      reason: 'wrong_prefix' | 'missing_prefix' | 'empty_number';
    }[] = [];

    // 用於追蹤在本次修復建議中已分配的編號，避免同次建議出現重複
    const plannedAssigned = new Map<string, Set<string>>();

    registrations.forEach(reg => {
      const comp = competitions.find(c => c.id === reg.competitionId);
      if (!comp) return;

      const expectedPrefix = (comp.prefix || '').trim();
      if (!expectedPrefix) return; // 賽事未設定前綴則跳過

      const rawNum = (reg.competitionNumber || '').trim();
      const branchObj = branches.find(b => b.id === reg.branchId);
      const branchName = branchObj?.name || '未知校區';

      const legitSet = compLegitNumbersMap.get(comp.id) || new Set();
      if (!plannedAssigned.has(comp.id)) {
        plannedAssigned.set(comp.id, new Set(legitSet));
      }
      const assignedSet = plannedAssigned.get(comp.id)!;

      if (!rawNum) {
        // 尚未編排編號
        let nextSeq = 1;
        let candidate = `${expectedPrefix}-${String(nextSeq).padStart(4, '0')}`;
        while (assignedSet.has(candidate.toUpperCase())) {
          nextSeq++;
          candidate = `${expectedPrefix}-${String(nextSeq).padStart(4, '0')}`;
        }
        assignedSet.add(candidate.toUpperCase());

        list.push({
          regId: reg.id,
          studentName: reg.studentName,
          competitionId: comp.id,
          competitionTitle: comp.title,
          branchName,
          expectedPrefix,
          currentNumber: '無編號',
          currentPrefix: '無',
          suggestedNumber: candidate,
          status: reg.status,
          reason: 'empty_number'
        });
        return;
      }

      // 檢查是否精確匹配官方前綴加上連字符 (例如 VEX-0001)
      const prefixWithDash = `${expectedPrefix}-`.toUpperCase();
      const isExactPrefix = rawNum.toUpperCase().startsWith(prefixWithDash);

      if (!isExactPrefix) {
        let extractedSuffix = '';
        let extractedPrefix = '';
        let reason: 'wrong_prefix' | 'missing_prefix' = 'wrong_prefix';

        if (rawNum.includes('-')) {
          const lastDash = rawNum.lastIndexOf('-');
          extractedPrefix = rawNum.substring(0, lastDash).trim();
          extractedSuffix = rawNum.substring(lastDash + 1).trim();
        } else if (/^\d+$/.test(rawNum)) {
          extractedPrefix = '純數字無前綴';
          extractedSuffix = rawNum.padStart(4, '0');
          reason = 'missing_prefix';
        } else {
          // 嘗試提取非數字前綴與尾端數字
          const match = rawNum.match(/^(.*?)(\d+)$/);
          if (match) {
            extractedPrefix = match[1] || '無連字符';
            extractedSuffix = match[2].padStart(4, '0');
          } else {
            extractedPrefix = rawNum;
            extractedSuffix = '0001';
          }
        }

        let candidate = `${expectedPrefix}-${extractedSuffix}`;
        if (assignedSet.has(candidate.toUpperCase())) {
          // 若直接替換前綴會導致重號，自動遞增尋找空位
          let seq = parseInt(extractedSuffix, 10) || 1;
          do {
            seq++;
            candidate = `${expectedPrefix}-${String(seq).padStart(4, '0')}`;
          } while (assignedSet.has(candidate.toUpperCase()));
        }
        assignedSet.add(candidate.toUpperCase());

        list.push({
          regId: reg.id,
          studentName: reg.studentName,
          competitionId: comp.id,
          competitionTitle: comp.title,
          branchName,
          expectedPrefix,
          currentNumber: rawNum,
          currentPrefix: extractedPrefix,
          suggestedNumber: candidate,
          status: reg.status,
          reason
        });
      }
    });

    return list;
  }, [registrations, competitions, branches]);

  const prefixAnomalyMap = useMemo(() => {
    return new Map(prefixAnomalies.map(a => [a.regId, a]));
  }, [prefixAnomalies]);

  const formatNewCompetitionNumber = (prefix: string, seq: number, padLength = 4): string => {
    const formattedSeq = String(seq).padStart(padLength, '0');
    if (!prefix) return formattedSeq;
    return `${prefix}-${formattedSeq}`;
  };

  interface RenumberPreviewItem {
    regId: string;
    studentName: string;
    compTitle: string;
    compId: string;
    createdAt: string;
    oldNumber: string;
    newNumber: string;
    isSharedReused: boolean;
  }

  // 計算預覽重排編號清單
  const plannedRenumbering = useMemo((): RenumberPreviewItem[] => {
    if (selectedReorderCompIds.length === 0) return [];

    const targetRegs = registrations.filter(r => selectedReorderCompIds.includes(r.competitionId));
    if (targetRegs.length === 0) return [];

    if (reorderMode === 'unified') {
      // 依學員遞交次序（報名時間 createdAt 由先至後）排序
      const sorted = [...targetRegs].sort((a, b) => {
        const timeDiff = parseDateTimeToTimestamp(a.createdAt) - parseDateTimeToTimestamp(b.createdAt);
        if (timeDiff !== 0) return timeDiff;
        return a.id.localeCompare(b.id);
      });

      let currentSeq = reorderStartSeq;
      const studentSeqMap = new Map<string, number>();
      const previewList: RenumberPreviewItem[] = [];

      sorted.forEach(reg => {
        const comp = competitions.find(c => c.id === reg.competitionId);
        const prefix = getRegistrationPrefix(reg, comp);
        const studentKey = reg.studentName.trim().toLowerCase();

        let assignedSeq: number;
        let isSharedReused = false;

        if (shareSameNumberForSameStudent && studentSeqMap.has(studentKey)) {
          assignedSeq = studentSeqMap.get(studentKey)!;
          isSharedReused = true;
        } else {
          assignedSeq = currentSeq;
          if (shareSameNumberForSameStudent) {
            studentSeqMap.set(studentKey, assignedSeq);
          }
          currentSeq++;
        }

        const newNumber = formatNewCompetitionNumber(prefix, assignedSeq, reorderPadLength);
        previewList.push({
          regId: reg.id,
          studentName: reg.studentName,
          compTitle: comp?.title || '未知項目',
          compId: reg.competitionId,
          createdAt: reg.createdAt,
          oldNumber: reg.competitionNumber || '無編號',
          newNumber,
          isSharedReused
        });
      });

      return previewList;
    } else {
      // 各選定項目獨立從 0001 開始排序
      const previewList: RenumberPreviewItem[] = [];

      selectedReorderCompIds.forEach(compId => {
        const comp = competitions.find(c => c.id === compId);
        const compRegs = targetRegs
          .filter(r => r.competitionId === compId)
          .sort((a, b) => {
            const timeDiff = parseDateTimeToTimestamp(a.createdAt) - parseDateTimeToTimestamp(b.createdAt);
            if (timeDiff !== 0) return timeDiff;
            return a.id.localeCompare(b.id);
          });

        let currentSeq = reorderStartSeq;
        compRegs.forEach(reg => {
          const prefix = getRegistrationPrefix(reg, comp);
          const newNumber = formatNewCompetitionNumber(prefix, currentSeq, reorderPadLength);
          previewList.push({
            regId: reg.id,
            studentName: reg.studentName,
            compTitle: comp?.title || '未知項目',
            compId: reg.competitionId,
            createdAt: reg.createdAt,
            oldNumber: reg.competitionNumber || '無編號',
            newNumber,
            isSharedReused: false
          });
          currentSeq++;
        });
      });

      return previewList;
    }
  }, [selectedReorderCompIds, registrations, competitions, reorderMode, reorderStartSeq, reorderPadLength, shareSameNumberForSameStudent]);

  // 一鍵加入選中比賽的共用群組所有成員
  const handleAddConnectedSharedComps = (compId: string) => {
    const targetComp = competitions.find(c => c.id === compId);
    if (!targetComp) return;
    const connectedIds = getConnectedSharedCompetitionIds(targetComp, competitions);
    setSelectedReorderCompIds(prev => Array.from(new Set([...prev, ...connectedIds])));
    notify(`已加入該共用群組之全部 ${connectedIds.length} 個比賽項目`, "info");
  };

  // 全選或取消全選比賽
  const handleToggleSelectAllComps = () => {
    const activeComps = competitions.filter(c => !c.isArchived);
    const activeCompIds = activeComps.map(c => c.id);
    const isAllActiveSelected = activeCompIds.length > 0 && activeCompIds.every(id => selectedReorderCompIds.includes(id));
    
    if (isAllActiveSelected) {
      setSelectedReorderCompIds([]);
    } else {
      setSelectedReorderCompIds(activeCompIds);
    }
  };

  // 執行批次重新編排編號
  const handleExecuteReorder = async () => {
    if (plannedRenumbering.length === 0) return;

    const toUpdate = plannedRenumbering.filter(item => item.oldNumber !== item.newNumber);
    if (toUpdate.length === 0) {
      notify("所選項目之比賽編號已符合此排序次序，無需變更", "info");
      setIsReorderModalOpen(false);
      return;
    }

    showModal({
      title: "確認重新排序比賽編號",
      message: `您即將依報名遞交次序，為 ${selectedReorderCompIds.length} 個比賽項目重新編排編號（由 0001 起，前綴保持不變）。\n\n共將更新 ${toUpdate.length} 筆學員報名記錄並同步至雲端伺服器。\n\n確認執行此重新編排程序？`,
      confirmLabel: "確認執行重新排序",
      onConfirm: async () => {
        setIsExecutingReorder(true);
        setReorderProgress({ current: 0, total: toUpdate.length });

        try {
          const chunkSize = 15;
          let completed = 0;

          for (let i = 0; i < toUpdate.length; i += chunkSize) {
            const chunk = toUpdate.slice(i, i + chunkSize);
            await Promise.all(
              chunk.map(async (item) => {
                const originalReg = registrations.find(r => r.id === item.regId);
                const currentValues = originalReg?.fieldData || {};
                await supabase.from('competition_registrations').update({
                  field_data: {
                    values: currentValues,
                    competition_number: item.newNumber
                  }
                }).eq('id', item.regId);
              })
            );
            completed += chunk.length;
            setReorderProgress({ current: Math.min(completed, toUpdate.length), total: toUpdate.length });
          }

          // 更新前端本地狀態
          const newNumMap = new Map(plannedRenumbering.map(p => [p.regId, p.newNumber]));
          setRegistrations(prev => prev.map(r => {
            if (newNumMap.has(r.id)) {
              return { ...r, competitionNumber: newNumMap.get(r.id) };
            }
            return r;
          }));

          notify(`已成功重新編排 ${selectedReorderCompIds.length} 個賽事，共更新 ${toUpdate.length} 筆編號！`, "success");
          setIsReorderModalOpen(false);
        } catch (err) {
          console.error("Reorder execution error:", err);
          notify("重新編排過程中發生錯誤，請檢查網路連線", "error");
        } finally {
          setIsExecutingReorder(false);
          setReorderProgress(null);
        }
      }
    });
  };

  // --- 前綴修復功能：單筆修復 ---
  const handleRepairSinglePrefix = async (anomaly: typeof prefixAnomalies[0], customNum?: string) => {
    const targetNumber = (customNum || customEditedNumbers[anomaly.regId] || anomaly.suggestedNumber).trim();
    if (!targetNumber) return notify("修復編號不能為空", "error");

    const originalReg = registrations.find(r => r.id === anomaly.regId);
    const currentValues = originalReg?.fieldData || {};

    const { error } = await supabase.from('competition_registrations').update({
      field_data: {
        values: currentValues,
        competition_number: targetNumber
      }
    }).eq('id', anomaly.regId);

    if (!handleSupabaseError(error, notify)) {
      setRegistrations(prev => prev.map(r => r.id === anomaly.regId ? {
        ...r,
        competitionNumber: targetNumber
      } : r));
      notify(`已修復學員「${anomaly.studentName}」編號為: ${targetNumber}`, "success");
    }
  };

  // --- 前綴修復功能：批量一鍵修復 ---
  const handleBatchRepairPrefixes = async (targets: typeof prefixAnomalies) => {
    if (targets.length === 0) return notify("未選取任何需修復的項目", "error");
    setIsExecutingPrefixRepair(true);
    setPrefixRepairProgress({ current: 0, total: targets.length });

    try {
      const chunkSize = 15;
      let completed = 0;
      const fixMap = new Map<string, string>();

      for (let i = 0; i < targets.length; i += chunkSize) {
        const chunk = targets.slice(i, i + chunkSize);
        await Promise.all(
          chunk.map(async (item) => {
            const finalNum = (customEditedNumbers[item.regId] || item.suggestedNumber).trim();
            fixMap.set(item.regId, finalNum);
            const originalReg = registrations.find(r => r.id === item.regId);
            const currentValues = originalReg?.fieldData || {};

            await supabase.from('competition_registrations').update({
              field_data: {
                values: currentValues,
                competition_number: finalNum
              }
            }).eq('id', item.regId);
          })
        );
        completed += chunk.length;
        setPrefixRepairProgress({ current: Math.min(completed, targets.length), total: targets.length });
      }

      setRegistrations(prev => prev.map(r => {
        if (fixMap.has(r.id)) {
          return { ...r, competitionNumber: fixMap.get(r.id) };
        }
        return r;
      }));

      notify(`🎉 成功修復 ${targets.length} 筆學員比賽編號前綴！所有編號已符合該比賽項目。`, "success");
      setSelectedAnomalyIds([]);
    } catch (err) {
      console.error("Batch prefix repair error:", err);
      notify("修復過程中發生錯誤，請檢查網路連線", "error");
    } finally {
      setIsExecutingPrefixRepair(false);
      setPrefixRepairProgress(null);
    }
  };

  // --- 欄位構建器功能 ---
  const addField = () => {
    const fieldId = `field-${Math.random().toString(36).substr(2, 5)}`;
    setNewComp(prev => ({
      ...prev,
      customFields: [...prev.customFields, { id: fieldId, label: '', type: 'text', required: true, options: [], optionsText: '', extraFee: 0 }]
    }));
  };

  const updateField = (id: string, updates: Partial<CompetitionField>) => {
    setNewComp(prev => ({
      ...prev,
      customFields: prev.customFields.map(f => f.id === id ? { ...f, ...updates } : f)
    }));
  };

  const removeField = (id: string) => {
    setNewComp(prev => ({
      ...prev,
      customFields: prev.customFields.filter(f => f.id !== id)
    }));
  };

  // --- 複製比賽項目 ---
  const handleDuplicateCompetition = (comp: Competition) => {
    setEditingCompId(null);
    setDuplicatingFromTitle(comp.title);

    // 複製自訂欄位並生成新的唯一 fieldId，完整保留名稱、類型、必填、選項與額外費用
    const clonedFields: CompetitionField[] = (comp.customFields || []).map((f, idx) => ({
      id: `field-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
      label: f.label,
      type: f.type,
      required: f.required ?? true,
      options: f.options ? [...f.options] : [],
      optionsText: f.optionsText || (f.options?.join(', ') || ''),
      extraFee: f.extraFee || 0
    }));

    const connectedSharedIds = getConnectedSharedCompetitionIds(comp, competitions).filter(id => id !== comp.id);
    const isShared = comp.isShared || connectedSharedIds.length > 0;
    const sharedCompetitionIds = Array.from(new Set([
      ...(comp.sharedCompetitionIds || []),
      ...connectedSharedIds
    ]));

    setNewComp({
      title: `${comp.title} (副本)`,
      openDate: comp.openDate || '',
      deadline: comp.deadline || '',
      fee: comp.fee || 0,
      quota: comp.quota || 50,
      customFields: clonedFields,
      prefix: comp.prefix || '',
      isShared: isShared,
      sharedCompetitionIds: sharedCompetitionIds,
      numberingType: comp.numberingType || 'sequential'
    });

    setIsCreating(true);
    setActiveTab('available');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    notify(`已成功複製「${comp.title}」之設定資料，請檢視與調整後由 Master 確認發佈`, 'info');
  };

  const handleSaveCompetition = async () => {
    if (!newComp.title?.trim() || !newComp.deadline?.trim()) {
      return notify("請填寫比賽名稱與截止日期", "error");
    }
    if (newComp.customFields.some(f => !f.label.trim())) {
      return notify("請填寫所有欄位的名稱", "error");
    }

    const processedFields = newComp.customFields.map(f => ({
      ...f,
      options: f.type === 'select' 
        ? (f.optionsText || '').split(',').map(s => s.trim()).filter(Boolean)
        : [],
      extraFee: f.type === 'tickbox' ? (f.extraFee || 0) : 0
    }));

    const isEdit = !!editingCompId;
    const actionTitle = isEdit 
      ? "確認更新比賽項目" 
      : duplicatingFromTitle 
        ? "Master 確認發佈新項目 (由副本複製)" 
        : "Master 確認發佈比賽項目";

    const actionMessage = isEdit
      ? `確定要儲存「${newComp.title}」的各項變更資料嗎？`
      : `請 Master 檢視並確認以下全新比賽項目資料，確認無誤後將正式發佈並即時開放至全港分校：\n\n` +
        `• 比賽名稱：${newComp.title}\n` +
        `• 開放時間：${newComp.openDate || '即時開放'}\n` +
        `• 截止日期：${newComp.deadline}\n` +
        `• 報名費用：HKD ${newComp.fee}\n` +
        `• 名額上限：${newComp.quota} 人\n` +
        `• 編號前綴：${newComp.prefix || '無 (預設 COMP)'}\n` +
        `• 編號方式：${newComp.numberingType === 'random' ? '隨機編號 (4 位隨機數 1000-9999)' : '順報名次序 (流水號 0001, 0002...)'}\n` +
        `• 共用編號：${newComp.isShared ? '已啟用' : '停用'}\n` +
        (newComp.isShared ? (
          (newComp.sharedCompetitionIds?.length || 0) > 0 
            ? `• 共享指定比賽 (${newComp.sharedCompetitionIds?.length} 個)：${competitions.filter(c => newComp.sharedCompetitionIds?.includes(c.id)).map(c => c.title).join('、')}\n  (系統將自動雙向同步，所選比賽亦會自動標記與本項目共用)\n`
            : `• 共享範圍：所有啟用共用的比賽群組\n`
        ) : '') +
        `• 自訂欄位：共 ${processedFields.length} 個欄位${processedFields.length > 0 ? `（${processedFields.map(f => f.label).join('、')}）` : ''}\n` +
        (duplicatingFromTitle ? `\n(此項目以「${duplicatingFromTitle}」為範本複製建立)` : '');

    showModal({
      title: actionTitle,
      message: actionMessage,
      confirmLabel: isEdit ? "確認更新" : "確認發佈新項目",
      onConfirm: async () => {
        setIsSaving(true);
        try {
          const compId = editingCompId || `COMP-${Date.now().toString().slice(-6)}`;
          const nowTime = getNowTimestamp();
          const existingComp = editingCompId ? competitions.find(c => c.id === editingCompId) : null;

          const competitionData: any = {
            id: compId,
            title: newComp.title.trim(),
            deadline: newComp.deadline,
            fee: newComp.fee,
            quota: newComp.quota,
            custom_fields: {
              fields: processedFields,
              prefix: newComp.prefix || '',
              is_shared: newComp.isShared,
              shared_competition_ids: newComp.isShared ? (newComp.sharedCompetitionIds || []) : [],
              numbering_type: newComp.numberingType || 'sequential',
              open_date: newComp.openDate || newComp.deadline,
              is_archived: existingComp ? (existingComp.isArchived || false) : false
            },
            created_at: existingComp ? existingComp.createdAt : nowTime
          };

          const savedComp: Competition = {
            id: compId,
            title: newComp.title.trim(),
            openDate: newComp.openDate || newComp.deadline,
            deadline: newComp.deadline,
            fee: Number(newComp.fee),
            quota: Number(newComp.quota),
            customFields: processedFields,
            prefix: newComp.prefix || undefined,
            isShared: newComp.isShared,
            sharedCompetitionIds: newComp.isShared ? (newComp.sharedCompetitionIds || []) : [],
            numberingType: newComp.numberingType || 'sequential',
            isArchived: existingComp ? (existingComp.isArchived || false) : false,
            createdAt: existingComp ? existingComp.createdAt : nowTime
          };

          // --- 雙向群組自動同步 (Bidirectional Group Synchronization) ---
          // 當 A 設定與 B, C, D, E 共用時，B, C, D, E 彼此及與 A 均自動設定為共用群組
          const targetGroupIds = newComp.isShared 
            ? Array.from(new Set([compId, ...(newComp.sharedCompetitionIds || [])]))
            : [];

          const prevGroupIds = existingComp?.isShared
            ? Array.from(new Set([compId, ...(existingComp.sharedCompetitionIds || [])]))
            : [];

          const siblingUpdates: Competition[] = [];

          // 1. 群組內的其他所有比賽：自動標記 isShared = true，且其 sharedCompetitionIds 包含其餘所有成員
          if (newComp.isShared && targetGroupIds.length > 1) {
            for (const otherId of targetGroupIds) {
              if (otherId === compId) continue;
              const sibling = competitions.find(c => c.id === otherId);
              if (sibling) {
                const otherMembers = targetGroupIds.filter(id => id !== otherId);
                const mergedIds = Array.from(new Set([...(sibling.sharedCompetitionIds || []), ...otherMembers]));
                siblingUpdates.push({
                  ...sibling,
                  isShared: true,
                  sharedCompetitionIds: mergedIds
                });
              }
            }
          }

          // 2. 原本在群組中，但本次被取消勾選的比賽：將 compId 從其名單移除
          const removedIds = prevGroupIds.filter(id => id !== compId && !targetGroupIds.includes(id));
          for (const remId of removedIds) {
            const sibling = competitions.find(c => c.id === remId);
            if (sibling) {
              const updatedIds = (sibling.sharedCompetitionIds || []).filter(id => id !== compId);
              siblingUpdates.push({
                ...sibling,
                isShared: updatedIds.length > 0,
                sharedCompetitionIds: updatedIds
              });
            }
          }

          // 同步雲端資料庫更新關聯比賽
          if (siblingUpdates.length > 0) {
            await Promise.all(siblingUpdates.map(sib => {
              return supabase.from('competitions').update(toDBRecord({
                id: sib.id,
                title: sib.title,
                deadline: sib.deadline,
                fee: sib.fee,
                quota: sib.quota,
                custom_fields: {
                  fields: sib.customFields,
                  prefix: sib.prefix || '',
                  is_shared: sib.isShared,
                  shared_competition_ids: sib.sharedCompetitionIds || [],
                  numbering_type: sib.numberingType || 'sequential',
                  open_date: sib.openDate || sib.deadline,
                  is_archived: sib.isArchived || false
                },
                created_at: sib.createdAt
              })).eq('id', sib.id);
            }));
          }

          if (isEdit) {
            // 更新現有比賽
            const { error } = await supabase.from('competitions')
              .update(toDBRecord(competitionData))
              .eq('id', editingCompId);
            
            if (!handleSupabaseError(error, notify)) {
              notify("比賽項目及關聯共用項目已成功更新", "success");
              // 即時更新本地 state
              setCompetitions(prev => {
                let list = prev.map(c => c.id === compId ? savedComp : c);
                siblingUpdates.forEach(sib => {
                  list = list.map(c => c.id === sib.id ? sib : c);
                });
                return list;
              });
              window.dispatchEvent(new CustomEvent('competitions-updated', { detail: savedComp }));
              setIsCreating(false);
              setEditingCompId(null);
              setDuplicatingFromTitle(null);
              setNewComp(initialCompState);
            }
          } else {
            // 插入新比賽
            const { error } = await supabase.from('competitions').insert([toDBRecord(competitionData)]);
            if (!handleSupabaseError(error, notify)) {
              notify("🎉 比賽項目已成功發佈！分校現已可即時查看與報名", "success");
              // 立即更新本地 state，包括關聯之共享項目
              setCompetitions(prev => {
                let list = [savedComp, ...prev.filter(c => c.id !== compId)];
                siblingUpdates.forEach(sib => {
                  list = list.map(c => c.id === sib.id ? sib : c);
                });
                return list;
              });
              window.dispatchEvent(new CustomEvent('competitions-updated', { detail: savedComp }));
              setIsCreating(false);
              setEditingCompId(null);
              setDuplicatingFromTitle(null);
              setNewComp(initialCompState);

              // 背景拉取確保資料庫完全同步
              supabase.from('competitions').select('*').then(({ data }) => {
                if (data) {
                  const mapped = data.map(mapCompetition).sort((a: any, b: any) => 
                    parseDateTimeToTimestamp(b.createdAt) - parseDateTimeToTimestamp(a.createdAt)
                  );
                  setCompetitions(mapped);
                }
              });
            }
          }
        } catch (err: any) {
          notify(`發佈過程發生異常: ${err?.message || '請稍後再試'}`, 'error');
        } finally {
          setIsSaving(false);
        }
      }
    });
  };

  const handleEditCompetition = (comp: Competition) => {
    const connectedSharedIds = getConnectedSharedCompetitionIds(comp, competitions).filter(id => id !== comp.id);
    const isShared = comp.isShared || connectedSharedIds.length > 0;
    const sharedCompetitionIds = Array.from(new Set([
      ...(comp.sharedCompetitionIds || []),
      ...connectedSharedIds
    ]));

    setEditingCompId(comp.id);
    setDuplicatingFromTitle(null);
    setNewComp({
      title: comp.title,
      openDate: comp.openDate,
      deadline: comp.deadline,
      fee: comp.fee,
      quota: comp.quota,
      customFields: comp.customFields.map(f => ({
        ...f,
        optionsText: f.optionsText || f.options?.join(', ') || ''
      })),
      prefix: comp.prefix || '',
      isShared: isShared,
      sharedCompetitionIds: sharedCompetitionIds,
      numberingType: comp.numberingType || 'sequential'
    });
    setIsCreating(true);
    setActiveTab('available');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // --- 匯出 CSV 功能 ---
  const handleExportCSV = () => {
    if (displayRegs.length === 0) {
      return notify("目前沒有可匯出的報名紀錄", "error");
    }

    const targetComp = competitions.find(c => c.id === selectedCompId);
    let headers: string[] = ["報名單號", "比賽編號", "學生姓名", "分校", "狀態", "參考單號", "提交時間"];
    
    // Collect all unique labels across all competitions if no specific competition is selected
    const allCustomLabels: string[] = Array.from(new Set(competitions.flatMap(c => c.customFields.map(f => f.label))));

    if (targetComp) {
      const customLabels = targetComp.customFields.map(f => f.label);
      headers.splice(3, 0, ...customLabels);
    } else {
      headers.splice(1, 0, "比賽項目");
      headers.splice(4, 0, ...allCustomLabels);
    }

    const rows = displayRegs.map(reg => {
      const comp = competitions.find(c => c.id === reg.competitionId);
      const branchName = branches.find(b => b.id === reg.branchId)?.name || "未知分校";
      const statusMap = { 'Pending': '待核准', 'Pending Payment': '待付款', 'Registered': '已報名' };
      
      let rowData: string[] = [
        reg.id,
        reg.competitionNumber || "N/A",
        reg.studentName,
        branchName,
        statusMap[reg.status as keyof typeof statusMap] || reg.status,
        reg.referenceId || "N/A",
        formatDateDMY(reg.createdAt)
      ];

      if (targetComp) {
        const customValues = targetComp.customFields.map(f => {
          const val = reg.fieldData[f.id] || "";
          if (f.type === 'tickbox') return val === 'true' ? '是' : '否';
          return val;
        });
        rowData.splice(3, 0, ...customValues);
      } else {
        rowData.splice(1, 0, comp?.title || "未知比賽");
        const customValues = allCustomLabels.map(label => {
          const field = comp?.customFields.find(f => f.label === label);
          if (!field) return "";
          const val = reg.fieldData[field.id] || "";
          if (field.type === 'tickbox') return val === 'true' ? '是' : '否';
          return val;
        });
        rowData.splice(4, 0, ...customValues);
      }

      return rowData.map(val => `"${val}"`).join(",");
    });

    const csvContent = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const fileName = targetComp ? `ICanCode_報名名單_${targetComp.title}.csv` : `ICanCode_全港報名總表.csv`;
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    link.click();
    notify("報名名單已匯出", "success");
  };

  // --- 分校功能：提交報名 ---
  const handleRegisterStudent = (comp: Competition) => {
    const regCount = registrations.filter(r => r.competitionId === comp.id).length;
    if (regCount >= comp.quota) return notify("名額已滿，無法報名", "error");

    const modalFields = [
      { id: 'studentName', label: '學員姓名', type: 'text' as const, placeholder: '輸入學生姓名', required: true },
      ...comp.customFields.map(f => ({
        id: f.id,
        label: f.label,
        type: f.type, 
        placeholder: f.type === 'select' ? '請選擇...' : `請輸入${f.label}`,
        options: f.options?.map(opt => ({ value: opt, label: opt })),
        required: f.required,
        extraFee: f.extraFee
      }))
    ];

    showModal({
      title: `學員報名 - ${comp.title}`,
      message: `基礎報名費用為 HKD ${comp.fee}。${comp.customFields.some(f => f.extraFee && f.extraFee > 0) ? '部分選項可能產生額外費用。' : ''}請填寫學員參賽資料：`,
      fields: modalFields,
      confirmLabel: "提交報名",
      onConfirm: async (vals: any) => {
        const { studentName, ...fieldData } = vals;
        if (!studentName?.trim()) return notify("請輸入學員姓名", "error");

        let competitionNumber = '';
        let finalFieldData = { ...fieldData };

        // 取得與當前比賽共享編號之完整群組比賽 ID 集合 (以防編號重覆及自動沿用編號)
        const sharedPoolIds = getConnectedSharedCompetitionIds(comp, competitions);
        const isCompShared = comp.isShared || sharedPoolIds.length > 1;

        // 如果是共用比賽，檢查該學員是否已在共享比賽池中擁有報名與編號
        if (isCompShared) {
          const existingReg = registrations.find(r => 
            r.studentName.trim().toLowerCase() === studentName.trim().toLowerCase() && 
            sharedPoolIds.includes(r.competitionId) &&
            r.competitionNumber
          );

          if (existingReg) {
            competitionNumber = existingReg.competitionNumber || '';
            // 自動填選相同的欄位資料 (如果欄位 ID 相同)
            finalFieldData = { ...existingReg.fieldData, ...fieldData };
          }
        }

        // 如果沒有現有編號，根據設定之「順報名次序」或「隨機編號」生成全新編號
        if (!competitionNumber) {
          const prefix = comp.prefix || 'COMP';
          // 排除當前池中（共用池或單項比賽）所有已佔用的編號，確保絕不重複！
          const existingNumbers = registrations
            .filter(r => sharedPoolIds.includes(r.competitionId))
            .map(r => r.competitionNumber)
            .filter(Boolean) as string[];

          const numberingType = comp.numberingType || 'sequential';

          if (numberingType === 'sequential') {
            // 順報名次序 (尋找當前前綴的最大流水號，再 +1)
            let maxSeq = 0;
            const prefixRegex = new RegExp(`^${prefix}-(\\d+)$`, 'i');
            existingNumbers.forEach(numStr => {
              const match = numStr.match(prefixRegex);
              if (match) {
                const val = parseInt(match[1], 10);
                if (!isNaN(val) && val > maxSeq) {
                  maxSeq = val;
                }
              }
            });

            let nextSeq = maxSeq + 1;
            let candidate = `${prefix}-${String(nextSeq).padStart(4, '0')}`;
            while (existingNumbers.includes(candidate)) {
              nextSeq++;
              candidate = `${prefix}-${String(nextSeq).padStart(4, '0')}`;
            }
            competitionNumber = candidate;
          } else {
            // 隨機編號 (4 位隨機數 1000 - 9999)
            let num: string;
            let attempts = 0;
            do {
              num = Math.floor(1000 + Math.random() * 9000).toString();
              attempts++;
              if (attempts > 9000) {
                num = Math.floor(10000 + Math.random() * 90000).toString();
              }
            } while (existingNumbers.includes(`${prefix}-${num}`));
            competitionNumber = `${prefix}-${num}`;
          }
        }

        const regData = {
          id: `REG-${Date.now().toString().slice(-6)}`,
          competition_id: comp.id,
          branch_id: branch.id,
          student_name: studentName.trim(),
          field_data: {
            values: finalFieldData,
            competition_number: competitionNumber
          },
          status: 'Pending'
        };

        const { error } = await supabase.from('competition_registrations').insert([toDBRecord(regData)]);
        if (!handleSupabaseError(error, notify)) {
          notify(`報名已提交，分配編號: ${competitionNumber}`, "success");
          setActiveTab('history');
          setSelectedCompId(comp.id);
        }
      }
    });
  };

  // --- 編輯報名紀錄 ---
  const handleEditRegistration = (reg: CompetitionRegistration) => {
    const comp = competitions.find(c => c.id === reg.competitionId);
    if (!comp) return;

    if (!isMaster && reg.status !== 'Pending') {
      return notify("報名已核准，如需修改請聯絡總校 MASTER", "error");
    }

    const modalFields = [
      { id: 'studentName', label: '學員姓名', type: 'text' as const, placeholder: '輸入姓名', required: true, defaultValue: reg.studentName },
      ...(isMaster ? [
        {
          id: 'competitionNumber',
          label: '比賽編號 (Master 專屬自訂)',
          type: 'text' as const,
          placeholder: comp?.prefix ? `例如: ${comp.prefix}-0001 (留空可清除編號)` : '例如: VEX-0001 (留空可清除編號)',
          required: false,
          defaultValue: reg.competitionNumber || ''
        },
        {
          id: 'branchId',
          label: '來源校區 (Master 可調動)',
          type: 'select' as const,
          placeholder: '選擇分校',
          options: branches.map(b => ({ value: b.id, label: b.name })),
          required: true,
          defaultValue: reg.branchId
        }
      ] : []),
      ...comp.customFields.map(f => ({
        id: f.id,
        label: f.label,
        type: f.type,
        placeholder: f.type === 'select' ? '請選擇...' : `請輸入${f.label}`,
        options: f.options?.map(opt => ({ value: opt, label: opt })),
        required: f.required,
        defaultValue: reg.fieldData[f.id] || ''
      }))
    ];

    showModal({
      title: isMaster ? "編輯報名資料 (MASTER 全權管理)" : "編輯報名資料",
      message: `正在修改學員「${reg.studentName}」的參賽資訊。${isMaster ? 'Master 可自由修改學員姓名、比賽編號、來源校區及各項自訂欄位。' : ''}注意：修改後將實時同步至雲端。`,
      fields: modalFields,
      confirmLabel: "儲存變更",
      onConfirm: async (vals: any) => {
        const { studentName, competitionNumber, branchId, ...fieldData } = vals;
        if (!studentName?.trim()) return notify("學員姓名不能為空", "error");

        const targetCompNumber = isMaster
          ? (typeof competitionNumber === 'string' ? competitionNumber.trim() : (reg.competitionNumber || ''))
          : (reg.competitionNumber || '');
        const targetBranchId = isMaster && branchId ? branchId : reg.branchId;

        const { error } = await supabase.from('competition_registrations')
          .update({ 
            student_name: studentName.trim(), 
            branch_id: targetBranchId,
            field_data: {
              values: fieldData,
              competition_number: targetCompNumber || null
            }
          })
          .eq('id', reg.id);

        if (!handleSupabaseError(error, notify)) {
          // 本地即時更新，免重新整理即可直接反映最新資料與比賽編號
          setRegistrations(prev => prev.map(r => r.id === reg.id ? {
            ...r,
            studentName: studentName.trim(),
            branchId: targetBranchId,
            competitionNumber: targetCompNumber || undefined,
            fieldData
          } : r));
          notify("報名資料與比賽編號已成功更新", "success");
        }
      }
    });
  };

  // --- Master 專屬：獨立快速修改比賽編號 ---
  const handleQuickEditCompNumber = (reg: CompetitionRegistration) => {
    if (!isMaster) return;
    const comp = competitions.find(c => c.id === reg.competitionId);

    showModal({
      title: "自訂比賽編號 (Master 專用)",
      message: `正在為學員「${reg.studentName}」(${comp?.title || '此項目'}) 設定或修改比賽編號。\n可填寫任意自訂格式（例如：${comp?.prefix || 'IC'}-0001），若留空則清除比賽編號。`,
      fields: [
        {
          id: 'competitionNumber',
          label: '比賽編號',
          type: 'text' as const,
          placeholder: comp?.prefix ? `例如: ${comp.prefix}-0001 (留空可清除編號)` : '例如: VEX-0001 (留空可清除編號)',
          required: false,
          defaultValue: reg.competitionNumber || ''
        }
      ],
      confirmLabel: "儲存編號",
      onConfirm: async (vals: any) => {
        const newNum = (vals?.competitionNumber || '').trim();
        const currentValues = reg.fieldData || {};

        const { error } = await supabase.from('competition_registrations')
          .update({
            field_data: {
              values: currentValues,
              competition_number: newNum || null
            }
          })
          .eq('id', reg.id);

        if (!handleSupabaseError(error, notify)) {
          setRegistrations(prev => prev.map(r => r.id === reg.id ? {
            ...r,
            competitionNumber: newNum || undefined
          } : r));
          notify(`學員「${reg.studentName}」的比賽編號已更新為: ${newNum || '（已清除編號）'}`, "success");
        }
      }
    });
  };

  const handleApproveRegistration = (reg: CompetitionRegistration) => {
    showModal({
      title: "核准報名申請",
      message: `正在核准 ${reg.studentName} 的報名。請輸入參考單號以供分校對數：`,
      inputType: 'text',
      confirmLabel: "確認核准",
      onConfirm: async (refId: string) => {
        if (!refId.trim()) return notify("請輸入參考單號", "error");
        
        const { error } = await supabase.from('competition_registrations')
          .update({ status: 'Pending Payment', reference_id: refId })
          .eq('id', reg.id);
          
        if (!handleSupabaseError(error, notify)) {
          notify("已核准報名，狀態轉為待付款", "success");
        }
      }
    });
  };

  const handleConfirmPayment = (reg: CompetitionRegistration) => {
    showModal({
      title: "確認收款",
      message: `確認已收到學員 ${reg.studentName} 的比賽報名費？確認後狀態將變更為「已報名」。`,
      confirmLabel: "確認收款",
      onConfirm: async () => {
        const { error } = await supabase.from('competition_registrations')
          .update({ status: 'Registered' })
          .eq('id', reg.id);
          
        if (!handleSupabaseError(error, notify)) {
          notify("報名流程已全數完成", "success");
        }
      }
    });
  };

  const handleEditReferenceId = (reg: CompetitionRegistration) => {
    showModal({
      title: "修改參考單號",
      message: `正在修改 ${reg.studentName} 的參考單號：`,
      inputType: 'text',
      inputValue: reg.referenceId || '',
      confirmLabel: "儲存修改",
      onConfirm: async (refId: string) => {
        if (!refId.trim()) return notify("請輸入參考單號", "error");
        
        const { error } = await supabase.from('competition_registrations')
          .update({ reference_id: refId })
          .eq('id', reg.id);
          
        if (!handleSupabaseError(error, notify)) {
          notify("參考單號已更新", "success");
        }
      }
    });
  };

  const handleRollbackRegistration = (reg: CompetitionRegistration) => {
    showModal({
      title: "回溯報名申請",
      message: `確認要將 ${reg.studentName} 的報名狀態回溯至「待核准」？參考單號將會被清除。`,
      confirmLabel: "確認回溯",
      onConfirm: async () => {
        const { error } = await supabase.from('competition_registrations')
          .update({ status: 'Pending', reference_id: null })
          .eq('id', reg.id);
          
        if (!handleSupabaseError(error, notify)) {
          notify("報名已回溯至待核准狀態", "info");
        }
      }
    });
  };

  const handleDeleteRegistration = (reg: CompetitionRegistration) => {
    showModal({
      title: isMaster ? "永久刪除報名紀錄" : "撤回報名申請",
      message: isMaster 
        ? `您確定要永久移除學員「${reg.studentName}」的這筆報名資料嗎？此操作不可逆。` 
        : `確定要取消學員「${reg.studentName}」的報名申請嗎？`,
      confirmLabel: "確認刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('competition_registrations').delete().eq('id', reg.id);
        if (!handleSupabaseError(error, notify)) {
          notify(isMaster ? "紀錄已從雲端徹底刪除" : "報名申請已撤回", "info");
        }
      }
    });
  };

  const handleDeleteCompetition = (comp: Competition) => {
    showModal({
      title: "刪除比賽項目",
      message: `確定要移除「${comp.title}」嗎？這將會同步清除雲端所有相關報名紀錄。`,
      confirmLabel: "徹底刪除",
      onConfirm: async () => {
        const { error } = await supabase.from('competitions').delete().eq('id', comp.id);
        if (!handleSupabaseError(error, notify)) {
          notify("項目已從雲端移除", "info");

          // 若其他比賽包含此項目的共用連結，自動將其移除並同步
          const siblingUpdates: Competition[] = [];
          competitions.forEach(c => {
            if (c.id !== comp.id && c.sharedCompetitionIds?.includes(comp.id)) {
              const updatedIds = c.sharedCompetitionIds.filter(id => id !== comp.id);
              siblingUpdates.push({
                ...c,
                isShared: updatedIds.length > 0,
                sharedCompetitionIds: updatedIds
              });
            }
          });

          if (siblingUpdates.length > 0) {
            siblingUpdates.forEach(async sib => {
              await supabase.from('competitions').update(toDBRecord({
                id: sib.id,
                title: sib.title,
                deadline: sib.deadline,
                fee: sib.fee,
                quota: sib.quota,
                custom_fields: {
                  fields: sib.customFields,
                  prefix: sib.prefix || '',
                  is_shared: sib.isShared,
                  shared_competition_ids: sib.sharedCompetitionIds || [],
                  numbering_type: sib.numberingType || 'sequential',
                  open_date: sib.openDate || sib.deadline,
                  is_archived: sib.isArchived || false
                },
                created_at: sib.createdAt
              })).eq('id', sib.id);
            });
          }

          setCompetitions(prev => {
            let list = prev.filter(c => c.id !== comp.id);
            siblingUpdates.forEach(sib => {
              list = list.map(c => c.id === sib.id ? sib : c);
            });
            return list;
          });
          window.dispatchEvent(new CustomEvent('competitions-updated', { detail: { id: comp.id, deleted: true } }));
          if (selectedCompId === comp.id) setSelectedCompId(null);
        }
      }
    });
  };

  const handleArchiveCompetition = (comp: Competition) => {
    const isArchiving = !comp.isArchived;
    showModal({
      title: isArchiving ? "封存比賽項目" : "取消封存比賽項目",
      message: isArchiving 
        ? `確定要封存「${comp.title}」嗎？封存後該項目將不再出現在「可報名比賽」列表中，但報名紀錄仍可查詢。`
        : `確定要取消封存「${comp.title}」嗎？該項目將重新出現在「可報名比賽」列表中。`,
      confirmLabel: isArchiving ? "確認封存" : "確認取消封存",
      onConfirm: async () => {
        // 獲取目前的 custom_fields 以進行更新
        const { data: currentComp, error: fetchError } = await supabase
          .from('competitions')
          .select('custom_fields')
          .eq('id', comp.id)
          .single();
        
        if (handleSupabaseError(fetchError, notify)) return;

        const updatedCustomFields = {
          ...(currentComp?.custom_fields || {}),
          is_archived: isArchiving
        };

        const { error } = await supabase.from('competitions')
          .update({ custom_fields: updatedCustomFields })
          .eq('id', comp.id);
        
        if (!handleSupabaseError(error, notify)) {
          notify(isArchiving ? "項目已封存" : "項目已取消封存", "success");
          setCompetitions(prev => prev.map(c => c.id === comp.id ? { ...c, isArchived: isArchiving } : c));
        }
      }
    });
  };

  const displayComps = useMemo(() => 
    competitions.filter(c => {
      const searchMatch = c.title.toLowerCase().includes(searchTerm.toLowerCase());
      const archiveMatch = showArchived ? true : !c.isArchived;
      return searchMatch && archiveMatch;
    }),
    [competitions, searchTerm, showArchived]
  );

  const displayRegs = useMemo(() => {
    return registrations.filter(r => {
      const branchMatch = isMaster ? (selectedBranchFilter === 'All' || r.branchId === selectedBranchFilter) : (r.branchId === branch.id);
      const comp = competitions.find(c => c.id === r.competitionId);
      
      let compMatch = true;
      if (selectedCompId) {
        compMatch = r.competitionId === selectedCompId;
      } else {
        // 當未選擇特定比賽時，根據 historyFilter 過濾
        if (historyFilter === 'active') {
          compMatch = !comp?.isArchived;
        } else {
          compMatch = !!comp?.isArchived;
        }
      }
      
      return branchMatch && compMatch;
    });
  }, [registrations, selectedCompId, selectedBranchFilter, isMaster, branch.id, historyFilter, competitions]);

  const getStatusStyle = (status: string) => {
    switch (status) {
      case 'Pending': return 'bg-brand-blue/10 text-brand-blue';
      case 'Pending Payment': return 'bg-brand-pink/10 text-brand-pink';
      case 'Registered': return 'bg-brand-teal/10 text-brand-teal';
      default: return 'bg-gray-100 text-gray-400';
    }
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-700 pb-20">
      <div className="flex bg-white dark:bg-dark-card rounded-2xl border-2 dark:border-dark-border shadow-md p-1.5 transition-all">
        <button onClick={() => { setActiveTab('available'); setIsCreating(false); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeTab === 'available' && !isCreating ? 'bg-brand-blue text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}>
          <Trophy className="w-4 h-4" /><span>可報名比賽</span>
        </button>
        <button onClick={() => { setActiveTab('history'); setIsCreating(false); }} className={`flex-1 py-3 font-black text-xs flex items-center justify-center space-x-2 rounded-xl transition-all ${activeTab === 'history' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}>
          <History className="w-4 h-4" /><span>{isMaster ? '全港報名表' : '校內報名紀錄'}</span>
        </button>
      </div>

      {activeTab === 'available' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-dark-card p-6 md:p-8 rounded-[2.5rem] border-2 dark:border-dark-border shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-6">
             <div className="flex items-center space-x-4">
                <div className="p-3 bg-brand-blue/10 rounded-2xl text-brand-blue shadow-inner"><Trophy className="w-7 h-7" /></div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-black text-gray-900 dark:text-gray-100 leading-none tracking-tight">比賽大廳</h2>
                    {isRealtimeActive && (
                      <div className="flex items-center space-x-1 px-2 py-0.5 bg-green-500/10 text-green-500 rounded-full text-[8px] font-black uppercase tracking-widest border border-green-500/20 animate-pulse">
                        <Radio className="w-2.5 h-2.5" />
                        <span>LIVE</span>
                      </div>
                    )}
                  </div>
                  <p className="text-[10px] text-gray-500 dark:text-gray-400 font-black uppercase tracking-widest mt-1.5">查看當前開放報名的全港賽事</p>
                </div>
             </div>
             <div className="flex items-center space-x-3 w-full md:w-auto">
                {isMaster && (
                  <button 
                    onClick={() => setShowArchived(!showArchived)}
                    className={`p-3 rounded-xl transition-all border-2 shadow-sm active:scale-95 ${showArchived ? 'bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 border-gray-900' : 'bg-white dark:bg-dark-card text-gray-400 border-gray-100 dark:border-dark-border hover:bg-gray-50 dark:hover:bg-dark-bg'}`}
                    title={showArchived ? '隱藏已封存項目' : '顯示已封存項目'}
                  >
                    {showArchived ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                  </button>
                )}
                <div className="relative flex-1 md:w-64">
                   <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                   <input type="text" placeholder="搜尋比賽名稱..." className="w-full pl-10 pr-4 py-3 bg-gray-50 dark:bg-dark-bg border dark:border-dark-border rounded-xl text-xs font-bold outline-none" value={searchTerm} onChange={(e)=>setSearchTerm(e.target.value)} />
                </div>
                {isMaster && !isCreating && (
                  <>
                    <button 
                      onClick={() => setIsReorderModalOpen(true)} 
                      className="px-4 py-3 bg-gradient-to-r from-indigo-600 to-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:brightness-110 transition-all flex items-center gap-2 active:scale-95 whitespace-nowrap"
                      title="多選比賽項目並依遞交次序重新排序比賽編號 (由 0001 起，前綴不變)"
                    >
                      <ArrowDownUp className="w-4 h-4" />
                      <span>重新排序比賽編號</span>
                      {selectedReorderCompIds.length > 0 && (
                        <span className="px-1.5 py-0.5 bg-white/25 rounded-md text-[10px] font-bold">
                          {selectedReorderCompIds.length}
                        </span>
                      )}
                    </button>
                    <button onClick={() => { setIsCreating(true); setEditingCompId(null); setDuplicatingFromTitle(null); setNewComp(initialCompState); }} className="px-5 py-3 bg-brand-blue text-white rounded-xl text-xs font-black shadow-lg hover:scale-105 transition-all flex items-center gap-2 whitespace-nowrap"><PlusCircle className="w-4 h-4" /><span>發佈新比賽</span></button>
                  </>
                )}
             </div>
          </div>

          {isCreating ? (
            <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 border-brand-blue/30 shadow-2xl overflow-visible animate-in slide-in-from-top-4 duration-500">
               <div className="p-8 border-b-2 dark:border-dark-border bg-brand-blue/5 flex items-center justify-between">
                  <div className="flex items-center space-x-3">
                    <div className="p-2.5 bg-brand-blue text-white rounded-xl shadow-lg">
                      {editingCompId ? <Edit3 className="w-5 h-5" /> : duplicatingFromTitle ? <Copy className="w-5 h-5" /> : <Plus className="w-5 h-5" />}
                    </div>
                    <div>
                      <h3 className="text-xl font-black text-gray-900 dark:text-gray-100">
                        {editingCompId ? '修改比賽項目' : duplicatingFromTitle ? '複製並編輯新項目' : '發佈全新賽事項目'}
                      </h3>
                      {duplicatingFromTitle && (
                        <p className="text-xs text-purple-600 dark:text-purple-400 font-bold mt-0.5">
                          以「{duplicatingFromTitle}」為資料範本建立
                        </p>
                      )}
                    </div>
                  </div>
                  <button onClick={() => { setIsCreating(false); setEditingCompId(null); setDuplicatingFromTitle(null); }} className="p-2 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-full transition-colors"><X className="w-6 h-6 text-gray-400" /></button>
               </div>
               {duplicatingFromTitle && (
                 <div className="mx-8 mt-6 px-5 py-3.5 rounded-2xl bg-purple-50 dark:bg-purple-950/30 border-2 border-purple-200 dark:border-purple-800 flex items-center justify-between gap-3 animate-in fade-in">
                   <div className="flex items-center space-x-3">
                     <div className="p-2 bg-purple-100 dark:bg-purple-900/50 rounded-xl text-purple-600 dark:text-purple-300">
                       <Copy className="w-4 h-4" />
                     </div>
                     <div>
                       <p className="text-xs font-black text-purple-900 dark:text-purple-200">
                         複製範本模式：以「{duplicatingFromTitle}」為基礎建立全新項目
                       </p>
                       <p className="text-[10px] text-purple-700/80 dark:text-purple-300/80 font-bold">
                         已自動帶入原項目的時間、名額、費用與自訂欄位。可自由修改，確認後由 Master 批准發佈。
                       </p>
                     </div>
                   </div>
                   <button
                     onClick={() => setDuplicatingFromTitle(null)}
                     className="text-[10px] font-black text-purple-600 dark:text-purple-400 hover:text-purple-800 px-3 py-1.5 rounded-xl hover:bg-purple-100 dark:hover:bg-purple-900/40 transition-colors whitespace-nowrap"
                   >
                     清除範本提示
                   </button>
                 </div>
               )}
               <div className="p-8 grid grid-cols-1 lg:grid-cols-2 gap-10">
                  <div className="space-y-6">
                    <h4 className="text-xs font-black text-gray-400 uppercase tracking-widest flex items-center"><Layers className="w-4 h-4 mr-2" /> 基本資訊設定</h4>
                    <div className="space-y-4">
                      <div className="space-y-1.5"><label className="text-[10px] font-black uppercase text-gray-500 ml-1">比賽名稱</label><input type="text" className="w-full px-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl font-bold" placeholder="例如: ICanCode 2024 夏季賽" value={newComp.title} onChange={e => setNewComp({...newComp, title: e.target.value})} /></div>
                      <div className="grid grid-cols-2 gap-4">
                        <CustomDateTimePicker label="開放報名日期與時間" value={newComp.openDate} onChange={val => setNewComp({...newComp, openDate: val})} />
                        <CustomDatePicker label="截止報名日期" value={newComp.deadline} onChange={val => setNewComp({...newComp, deadline: val})} />
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase text-gray-500 ml-1">名額上限</label>
                          <input type="number" className="w-full px-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl font-bold" value={newComp.quota} onChange={e => setNewComp({...newComp, quota: parseInt(e.target.value) || 0})} />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[10px] font-black uppercase text-gray-500 ml-1">報名費用 (HKD)</label>
                          <div className="relative">
                            <DollarSign className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                            <input type="number" className="w-full pl-10 pr-5 py-3.5 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-2xl font-bold" value={newComp.fee} onChange={e => setNewComp({...newComp, fee: parseFloat(e.target.value) || 0})} />
                          </div>
                        </div>
                      </div>

                      {/* 編號生成方式與前綴 */}
                      <div className="space-y-3 p-4 bg-gray-50/80 dark:bg-dark-bg/60 border-2 border-gray-100 dark:border-dark-border rounded-2xl">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div className="space-y-1.5">
                            <label className="text-[10px] font-black uppercase text-gray-500 ml-1">編號前綴 (Prefix)</label>
                            <input 
                              type="text" 
                              className="w-full px-4 py-3 bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-xl font-bold text-xs" 
                              placeholder="例如: MATH、CODE (預設 COMP)" 
                              value={newComp.prefix} 
                              onChange={e => setNewComp({...newComp, prefix: e.target.value.toUpperCase()})} 
                            />
                          </div>
                          <div className="space-y-1.5">
                            <label className="text-[10px] font-black uppercase text-gray-500 ml-1 flex items-center justify-between">
                              <span>編號生成方式</span>
                              <span className="text-[9px] text-gray-400 font-bold">
                                {newComp.numberingType === 'random' ? '4 位隨機數' : '流水號順序'}
                              </span>
                            </label>
                            <div className="grid grid-cols-2 gap-1.5 p-1 bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-xl">
                              <button
                                type="button"
                                onClick={() => setNewComp({ ...newComp, numberingType: 'sequential' })}
                                className={`py-2 px-2 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-1.5 ${
                                  newComp.numberingType === 'sequential'
                                    ? 'bg-brand-blue text-white shadow-sm'
                                    : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'
                                }`}
                              >
                                <ArrowDownUp className="w-3.5 h-3.5 shrink-0" />
                                <span className="whitespace-nowrap">順次序</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setNewComp({ ...newComp, numberingType: 'random' })}
                                className={`py-2 px-2 rounded-lg text-xs font-black transition-all flex items-center justify-center gap-1.5 ${
                                  newComp.numberingType === 'random'
                                    ? 'bg-purple-600 text-white shadow-sm'
                                    : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'
                                }`}
                              >
                                <Shuffle className="w-3.5 h-3.5 shrink-0" />
                                <span className="whitespace-nowrap">隨機</span>
                              </button>
                            </div>
                          </div>
                        </div>
                        <div className="text-[10px] text-gray-400 font-bold px-1">
                          {newComp.numberingType === 'random' 
                            ? '🎲 隨機編號模式：系統將由 1000 - 9999 隨機抽取號碼並自動防重。' 
                            : '🔢 順序次序模式：系統將按報名先後次序自動遞增 (例如 0001, 0002...)。'}
                        </div>
                      </div>

                      {/* 共用編號與資料設定 */}
                      <div className="space-y-3 p-4 bg-gray-50/80 dark:bg-dark-bg/60 border-2 border-gray-100 dark:border-dark-border rounded-2xl">
                        <div className="flex items-center justify-between">
                          <div className="space-y-0.5">
                            <label className="text-xs font-black text-gray-700 dark:text-gray-200 flex items-center gap-1.5">
                              <Share2 className="w-4 h-4 text-brand-blue" />
                              <span>共用編號與學員資料</span>
                            </label>
                            <p className="text-[10px] text-gray-400 font-bold">
                              與指定比賽共享編號池，學員重覆報名時自動沿用編號，新號碼跨比賽不重覆
                            </p>
                          </div>
                          <label className="flex items-center cursor-pointer">
                            <input 
                              type="checkbox" 
                              className="sr-only peer" 
                              checked={newComp.isShared} 
                              onChange={e => {
                                const checked = e.target.checked;
                                setNewComp(prev => ({
                                  ...prev,
                                  isShared: checked,
                                  sharedCompetitionIds: checked ? (prev.sharedCompetitionIds || []) : []
                                }));
                              }} 
                            />
                            <div className="relative w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-brand-blue"></div>
                            <span className="ms-2.5 text-xs font-black text-gray-600 dark:text-gray-300">
                              {newComp.isShared ? '已啟用' : '停用'}
                            </span>
                          </label>
                        </div>

                        {newComp.isShared && (
                          <div className="mt-3 pt-3 border-t border-gray-200/60 dark:border-dark-border space-y-2.5 animate-in fade-in slide-in-from-top-2 duration-300">
                            <div className="flex items-center justify-between">
                              <span className="text-[10px] font-black uppercase text-gray-500 tracking-wider">
                                選擇需要共享編號的比賽項目（以免編號重覆）：
                              </span>
                              {competitions.filter(c => c.id !== editingCompId).length > 0 && (
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const allOtherIds = competitions.filter(c => c.id !== editingCompId).map(c => c.id);
                                      setNewComp(prev => ({ ...prev, sharedCompetitionIds: allOtherIds }));
                                    }}
                                    className="text-[9px] font-black text-brand-blue hover:underline px-1.5 py-0.5"
                                  >
                                    全選全部
                                  </button>
                                  <span className="text-gray-300 text-xs">|</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setNewComp(prev => ({ ...prev, sharedCompetitionIds: [] }));
                                    }}
                                    className="text-[9px] font-black text-gray-400 hover:text-gray-600 hover:underline px-1.5 py-0.5"
                                  >
                                    清空
                                  </button>
                                </div>
                              )}
                            </div>

                            {competitions.filter(c => c.id !== editingCompId).length === 0 ? (
                              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-[11px] font-bold text-amber-700 dark:text-amber-300 flex items-center gap-2">
                                <Info className="w-4 h-4 shrink-0" />
                                <span>目前暫無其他比賽。此項目已啟用共用，日後建立其他比賽時可直接勾選與此比賽共享。</span>
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[170px] overflow-y-auto pr-1 custom-scrollbar">
                                {competitions
                                  .filter(c => c.id !== editingCompId)
                                  .map(otherComp => {
                                    const isSelected = newComp.sharedCompetitionIds?.includes(otherComp.id);
                                    return (
                                      <label
                                        key={otherComp.id}
                                        className={`flex items-start gap-2.5 p-2.5 rounded-xl border-2 cursor-pointer transition-all ${
                                          isSelected
                                            ? 'bg-blue-50/80 dark:bg-blue-950/40 border-brand-blue text-gray-900 dark:text-gray-100 shadow-sm'
                                            : 'bg-white dark:bg-dark-card border-gray-100 dark:border-dark-border text-gray-500 hover:border-gray-200'
                                        }`}
                                      >
                                        <input
                                          type="checkbox"
                                          className="mt-0.5 rounded text-brand-blue focus:ring-brand-blue w-4 h-4"
                                          checked={isSelected}
                                          onChange={e => {
                                            const checked = e.target.checked;
                                            setNewComp(prev => {
                                              const current = prev.sharedCompetitionIds || [];
                                              const next = checked
                                                ? [...current, otherComp.id]
                                                : current.filter(id => id !== otherComp.id);
                                              return { ...prev, sharedCompetitionIds: next };
                                            });
                                          }}
                                        />
                                        <div className="min-w-0 flex-1">
                                          <div className="text-xs font-black truncate">{otherComp.title}</div>
                                          <div className="text-[9px] font-bold text-gray-400 flex items-center gap-2 mt-0.5">
                                            {otherComp.prefix && <span>前綴: {otherComp.prefix}</span>}
                                            <span>{otherComp.isShared ? '🟢 已設共用' : '⚪ 未設共用'}</span>
                                          </div>
                                        </div>
                                      </label>
                                    );
                                  })}
                              </div>
                            )}

                            <div className="p-2.5 bg-blue-500/5 rounded-xl border border-blue-500/10 text-[10px] text-blue-800 dark:text-blue-300 font-bold flex items-center gap-2">
                              <Sparkles className="w-3.5 h-3.5 text-brand-blue shrink-0" />
                              <span>已選取 {newComp.sharedCompetitionIds?.length || 0} 個共享比賽。系統已具備「雙向群組自動同步」（設定 A 與 B、C、D、E 共享後，B、C、D、E 亦會自動互相關聯與共享），同一學員報名時將自動共用編號，新號碼亦將跨項目自動排重！</span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-6">
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-black text-gray-400 uppercase tracking-widest flex items-center"><List className="w-4 h-4 mr-2" /> 分校必填欄位構建</h4>
                      <button onClick={addField} className="flex items-center space-x-2 px-4 py-2 bg-brand-teal/10 text-brand-teal rounded-xl text-[10px] font-black hover:bg-brand-teal hover:text-white transition-all"><Plus className="w-3 h-3" /><span>新增項目</span></button>
                    </div>
                    <div className="space-y-3 max-h-[350px] overflow-y-auto pr-2 custom-scrollbar">
                      {newComp.customFields.length === 0 ? (
                        <div className="py-12 border-2 border-dashed border-gray-100 dark:border-dark-border rounded-[2rem] flex flex-col items-center justify-center text-gray-300">
                          <PlusCircle className="w-10 h-10 mb-3 opacity-20" />
                          <p className="text-[10px] font-black uppercase tracking-widest">點擊上方按鈕開始構建報名表</p>
                        </div>
                      ) : newComp.customFields.map((field, idx) => (
                        <div key={field.id} className="p-5 bg-gray-50 dark:bg-dark-bg/50 rounded-2xl border-2 border-gray-100 dark:border-dark-border space-y-4 animate-in slide-in-from-right duration-300">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <span className="text-[10px] font-black text-brand-blue uppercase">欄位 #{idx + 1}</span>
                                <div className="flex items-center space-x-2 px-2 py-0.5 bg-brand-blue/10 rounded text-[8px] font-black text-brand-blue uppercase">必填</div>
                            </div>
                            <button onClick={() => removeField(field.id)} className="p-1.5 text-gray-300 hover:text-red-500 transition-colors"><Trash2 className="w-4 h-4" /></button>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1">
                               <label className="text-[9px] font-black uppercase text-gray-400 ml-1">欄位名稱</label>
                               <input type="text" placeholder="例如: T-Shirt 尺寸" className="w-full px-4 py-2.5 bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold" value={field.label} onChange={e => updateField(field.id, { label: e.target.value })} />
                            </div>
                            <div className="space-y-1">
                               <label className="text-[9px] font-black uppercase text-gray-400 ml-1">資料類型</label>
                               <select className="w-full px-4 py-2.5 bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none" value={field.type} onChange={e => updateField(field.id, { type: e.target.value as CompetitionFieldType })}>
                                  <option value="text">標準文字框 (Textbox)</option>
                                  <option value="select">下拉選單 (Dropdown)</option>
                                  <option value="date">日期選擇 (Date Picker)</option>
                                  <option value="tickbox">勾選框 (Tickbox)</option>
                               </select>
                            </div>
                          </div>
                          {field.type === 'tickbox' && (
                            <div className="animate-in fade-in duration-300">
                               <label className="text-[9px] font-black uppercase text-gray-400 ml-1">勾選時額外收費 (HKD)</label>
                               <input 
                                  type="number" 
                                  placeholder="0" 
                                  className="w-full px-4 py-2.5 bg-white dark:bg-dark-card border border-brand-pink/20 rounded-xl text-xs font-bold" 
                                  value={field.extraFee || 0} 
                                  onChange={e => updateField(field.id, { extraFee: parseFloat(e.target.value) || 0 })} 
                                />
                            </div>
                          )}
                          {field.type === 'select' && (
                            <div className="animate-in fade-in duration-300">
                               <label className="text-[9px] font-black uppercase text-gray-400 ml-1">選單選項 (請以逗號隔開)</label>
                               <input 
                                  type="text" 
                                  placeholder="S, M, L, XL" 
                                  className="w-full px-4 py-2.5 bg-white dark:bg-dark-card border border-brand-teal/20 rounded-xl text-xs font-bold" 
                                  value={field.optionsText || ''} 
                                  onChange={e => updateField(field.id, { optionsText: e.target.value })} 
                               />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
               </div>
               <div className="p-8 bg-gray-50/50 dark:bg-dark-bg/50 border-t-2 dark:border-dark-border flex justify-end space-x-4">
                  <button onClick={() => { setIsCreating(false); setEditingCompId(null); setDuplicatingFromTitle(null); }} className="px-8 py-3 text-gray-400 font-black text-xs uppercase tracking-widest hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl transition-all">取消</button>
                  <button 
                    disabled={isSaving}
                    onClick={handleSaveCompetition} 
                    className="px-10 py-3 bg-brand-blue text-white rounded-xl text-xs font-black shadow-xl hover:scale-105 transition-all disabled:opacity-50 disabled:scale-100 flex items-center gap-2"
                  >
                    {editingCompId ? (
                      <>
                        <Edit3 className="w-4 h-4" />
                        <span>儲存變更</span>
                      </>
                    ) : duplicatingFromTitle ? (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Master 確認發佈新項目</span>
                      </>
                    ) : (
                      <>
                        <PlusCircle className="w-4 h-4" />
                        <span>確認發佈比賽</span>
                      </>
                    )}
                  </button>
               </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {displayComps.map(comp => {
                const regCount = registrations.filter(r => r.competitionId === comp.id).length;
                
                // 解析開放日期時間 DD/MM/YYYY HH:mm
                const parseCompDate = (str: string) => {
                  if (!str) return new Date();
                  const [datePart, timePart] = str.split(' ');
                  const [d, m, y] = datePart.split('/').map(Number);
                  const date = new Date(y, m - 1, d);
                  if (timePart) {
                    const [h, min] = timePart.split(':').map(Number);
                    date.setHours(h, min, 0, 0);
                  } else {
                    date.setHours(0, 0, 0, 0);
                  }
                  return date;
                };

                const openDateObj = parseCompDate(comp.openDate);
                const deadlineObj = parseCompDate(comp.deadline);
                
                const isNotYetOpen = openDateObj > now;
                const isClosed = deadlineObj < now;

                // 計算倒數計時
                const getCountdown = () => {
                  if (!isNotYetOpen) return null;
                  const diff = openDateObj.getTime() - now.getTime();
                  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
                  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
                  const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
                  const secs = Math.floor((diff % (1000 * 60)) / 1000);
                  
                  if (days > 0) return `${days}天 ${hours}小時 ${mins}分`;
                  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
                };
                
                return (
                  <div key={comp.id} className={`bg-white dark:bg-dark-card rounded-[2.5rem] border-2 shadow-xl p-6 flex flex-col hover-lift relative group overflow-hidden transition-all ${
                    selectedReorderCompIds.includes(comp.id) ? 'border-brand-blue ring-2 ring-brand-blue/20' : 'dark:border-dark-border'
                  }`}>
                    {isMaster && (
                      <div className="absolute top-4 left-4 z-10">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedReorderCompIds(prev =>
                              prev.includes(comp.id) ? prev.filter(id => id !== comp.id) : [...prev, comp.id]
                            );
                          }}
                          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[10px] font-black transition-all shadow-sm ${
                            selectedReorderCompIds.includes(comp.id)
                              ? 'bg-brand-blue text-white shadow-brand-blue/30 scale-105'
                              : 'bg-white/90 dark:bg-dark-card/90 text-gray-400 border border-gray-200 dark:border-dark-border hover:text-brand-blue hover:border-brand-blue/40'
                          }`}
                          title="勾選以多選此項目進行重新排序編號"
                        >
                          <span className={`w-3.5 h-3.5 rounded flex items-center justify-center ${selectedReorderCompIds.includes(comp.id) ? 'bg-white text-brand-blue' : 'border border-gray-300 dark:border-gray-600'}`}>
                            {selectedReorderCompIds.includes(comp.id) && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                          </span>
                          <span>{selectedReorderCompIds.includes(comp.id) ? '已選取' : '多選'}</span>
                        </button>
                      </div>
                    )}
                    {isMaster && (
                      <div className="absolute top-4 right-4 flex items-center space-x-1.5 z-10 bg-white/90 dark:bg-dark-card/90 backdrop-blur-md p-1 rounded-2xl border border-gray-100 dark:border-dark-border shadow-sm">
                        <button onClick={() => handleArchiveCompetition(comp)} className={`p-2 rounded-xl transition-colors ${comp.isArchived ? 'text-brand-teal hover:bg-brand-teal/10' : 'text-gray-400 hover:text-brand-teal hover:bg-brand-teal/10'}`} title={comp.isArchived ? "取消封存" : "封存項目"}>
                          {comp.isArchived ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                        </button>
                        <button onClick={() => handleDuplicateCompetition(comp)} className="p-2 rounded-xl text-gray-400 hover:text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors" title="複製此項目並編輯新比賽">
                          <Copy className="w-4 h-4" />
                        </button>
                        <button onClick={() => handleEditCompetition(comp)} className="p-2 rounded-xl text-gray-400 hover:text-brand-blue hover:bg-brand-blue/10 transition-colors" title="修改項目"><Edit3 className="w-4 h-4" /></button>
                        <button onClick={() => handleDeleteCompetition(comp)} className="p-2 rounded-xl text-gray-400 hover:text-red-500 hover:bg-red-500/10 transition-colors" title="刪除項目"><Trash2 className="w-4 h-4" /></button>
                      </div>
                    )}
                    <h3 className={`text-lg font-black text-gray-900 dark:text-gray-100 mb-2 h-14 line-clamp-2 leading-tight ${isMaster ? 'pt-7 pr-4' : 'pr-6'}`}>{comp.title}</h3>
                    <div className="flex flex-wrap items-center gap-1.5 mb-4">
                      {comp.prefix && (
                        <span className="px-2 py-0.5 bg-gray-100 dark:bg-dark-bg text-gray-600 dark:text-gray-300 rounded-lg text-[9px] font-black tracking-wider">
                          前綴: {comp.prefix}
                        </span>
                      )}
                      <span className="px-2 py-0.5 bg-brand-blue/10 text-brand-blue rounded-lg text-[9px] font-black flex items-center gap-1">
                        {comp.numberingType === 'random' ? (
                          <>
                            <Shuffle className="w-2.5 h-2.5" />
                            <span>隨機編號</span>
                          </>
                        ) : (
                          <>
                            <ArrowDownUp className="w-2.5 h-2.5" />
                            <span>順序編號</span>
                          </>
                        )}
                      </span>
                      {(() => {
                        const connectedIds = getConnectedSharedCompetitionIds(comp, competitions).filter(id => id !== comp.id);
                        const isCompShared = comp.isShared || connectedIds.length > 0;
                        if (!isCompShared) return null;
                        const sharedCompsList = competitions.filter(c => connectedIds.includes(c.id));
                        return (
                          <span 
                            className="px-2 py-0.5 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 rounded-lg text-[9px] font-black flex items-center gap-1"
                            title={
                              sharedCompsList.length > 0
                                ? `共用編號群組（雙向共用）：與 ${sharedCompsList.map(c => c.title).join('、')} 共享編號池`
                                : '共用編號池'
                            }
                          >
                            <Share2 className="w-2.5 h-2.5" />
                            <span>共用編號{sharedCompsList.length > 0 ? ` (${sharedCompsList.length})` : ''}</span>
                          </span>
                        );
                      })()}
                    </div>
                    <div className="space-y-3 mb-6 flex-1">
                      {isNotYetOpen && (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between p-3 bg-brand-blue/5 rounded-2xl border border-brand-blue/10">
                            <div className="flex items-center space-x-2 text-brand-blue"><Clock className="w-4 h-4" /><span className="text-[9px] font-black uppercase tracking-widest">開放時間</span></div>
                            <span className="text-xs font-black text-brand-blue">{comp.openDate}</span>
                          </div>
                          <div className="flex items-center justify-between p-3 bg-brand-blue/10 rounded-2xl border-2 border-brand-blue/20 animate-pulse">
                            <div className="flex items-center space-x-2 text-brand-blue"><Timer className="w-4 h-4" /><span className="text-[9px] font-black uppercase tracking-widest">距離開放</span></div>
                            <span className="text-sm font-black text-brand-blue font-mono">{getCountdown()}</span>
                          </div>
                        </div>
                      )}
                      <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-dark-bg rounded-2xl">
                        <div className="flex items-center space-x-2 text-gray-400"><Calendar className="w-4 h-4" /><span className="text-[9px] font-black uppercase tracking-widest">截止日期</span></div>
                        <span className="text-xs font-black dark:text-gray-200">{comp.deadline}</span>
                      </div>
                      <div className="flex items-center justify-between p-3 bg-gray-50 dark:bg-dark-bg rounded-2xl">
                        <div className="flex items-center space-x-2 text-gray-400"><Users className="w-4 h-4" /><span className="text-[9px] font-black uppercase tracking-widest">剩餘名額</span></div>
                        <span className={`text-xs font-black ${regCount >= comp.quota ? 'text-red-500' : 'text-brand-teal'}`}>{Math.max(0, comp.quota - regCount)} / {comp.quota}</span>
                      </div>
                      <div className="flex items-center justify-between p-3 bg-brand-pink/5 rounded-2xl border border-brand-pink/10">
                        <div className="flex items-center space-x-2 text-brand-pink"><DollarSign className="w-4 h-4" /><span className="text-[9px] font-black uppercase tracking-widest">報名費用</span></div>
                        <span className="text-sm font-black text-brand-pink">$ {comp.fee}</span>
                      </div>
                    </div>
                    <button 
                      disabled={isNotYetOpen || isClosed || regCount >= comp.quota}
                      onClick={() => handleRegisterStudent(comp)}
                      className={`w-full py-4 rounded-2xl font-black text-sm flex items-center justify-center space-x-2 transition-all active:scale-95 shadow-lg ${isNotYetOpen || isClosed || regCount >= comp.quota ? 'bg-gray-100 dark:bg-dark-bg text-gray-400' : 'bg-brand-blue text-white shadow-brand-blue/20 hover:brightness-110'}`}
                    >
                      {isNotYetOpen ? <Clock className="w-4 h-4" /> : <Send className="w-4 h-4" />}
                      <span>{isNotYetOpen ? '尚未開放報名' : isClosed ? '已截止報名' : regCount >= comp.quota ? '名額已滿' : '立即報名'}</span>
                    </button>
                  </div>
                );
              })}
              {displayComps.length === 0 && (
                <div className="col-span-full py-32 text-center text-gray-300 dark:text-gray-700 font-black italic uppercase tracking-[0.2em]">目前暫無開放中的比賽項目</div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="space-y-6">
          {isMaster && (
            <div className="flex bg-white dark:bg-dark-card p-1.5 rounded-2xl border-2 dark:border-dark-border shadow-sm w-fit mx-auto transition-all">
              <button 
                onClick={() => { setHistoryFilter('active'); setSelectedCompId(null); }} 
                className={`px-8 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 ${historyFilter === 'active' ? 'bg-brand-teal text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}
              >
                <Clock className="w-4 h-4" />
                <span>進行中項目</span>
              </button>
              <button 
                onClick={() => { setHistoryFilter('archived'); setSelectedCompId(null); }} 
                className={`px-8 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest transition-all flex items-center gap-2 ${historyFilter === 'archived' ? 'bg-gray-900 text-white shadow-lg' : 'text-gray-400 hover:bg-gray-50 dark:hover:bg-dark-bg'}`}
              >
                <Archive className="w-4 h-4" />
                <span>已封存紀錄</span>
              </button>
            </div>
          )}

          <div className="bg-white dark:bg-dark-card p-4 rounded-3xl border-2 dark:border-dark-border shadow-xl">
             <div className="flex items-center gap-2 overflow-x-auto pb-2 custom-scrollbar">
                <button 
                  onClick={() => setSelectedCompId(null)} 
                  className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase whitespace-nowrap transition-all border-2 ${!selectedCompId ? 'bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 border-gray-900' : 'bg-white dark:bg-dark-card text-gray-400 border-transparent hover:bg-gray-100'}`}
                >
                  {historyFilter === 'active' ? '全部進行中' : '全部已封存'}
                </button>
                {competitions
                  .filter(c => {
                    if (!isMaster) return !c.isArchived;
                    return historyFilter === 'active' ? !c.isArchived : c.isArchived;
                  })
                  .map(comp => (
                    <button 
                      key={comp.id} 
                      onClick={() => setSelectedCompId(comp.id)} 
                      className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase whitespace-nowrap transition-all border-2 flex items-center gap-2 ${selectedCompId === comp.id ? 'bg-brand-teal text-white border-brand-teal shadow-lg' : 'bg-white dark:bg-dark-card text-gray-400 border-transparent hover:bg-gray-100'}`}
                    >
                      <Trophy className="w-3.5 h-3.5" />
                      {comp.title}
                    </button>
                  ))}
             </div>
          </div>

          <div className="bg-white/50 dark:bg-dark-card/50 backdrop-blur-md p-6 rounded-[2.5rem] border-2 dark:border-dark-border shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-6">
             <div className="flex items-center space-x-3">
               <ClipboardList className="w-6 h-6 text-brand-teal" />
               <div className="flex items-center gap-2">
                 <h2 className="text-lg font-black text-gray-900 dark:text-gray-100">{selectedCompId ? competitions.find(c => c.id === selectedCompId)?.title : '全項目報名清單'}</h2>
                 {selectedCompId && (
                   <div className="flex items-center gap-2">
                     {competitions.find(c => c.id === selectedCompId)?.isArchived && (
                       <span className="px-2 py-0.5 bg-gray-100 text-gray-500 rounded-full text-[8px] font-black uppercase tracking-widest border border-gray-200 flex items-center gap-1">
                         <Archive className="w-2.5 h-2.5" />
                         <span>已封存</span>
                       </span>
                     )}
                    {isMaster && (
                      <div className="flex items-center space-x-1">
                        <button 
                          onClick={() => handleDuplicateCompetition(competitions.find(c => c.id === selectedCompId)!)}
                          className="p-1.5 text-gray-400 hover:text-purple-600 transition-colors"
                          title="複製此項目並編輯新比賽"
                        >
                          <Copy className="w-4 h-4" />
                        </button>
                        <button 
                          onClick={() => handleArchiveCompetition(competitions.find(c => c.id === selectedCompId)!)}
                          className="p-1.5 text-gray-400 hover:text-brand-teal transition-colors"
                          title={competitions.find(c => c.id === selectedCompId)?.isArchived ? "取消封存" : "封存此比賽"}
                        >
                          {competitions.find(c => c.id === selectedCompId)?.isArchived ? <ArchiveRestore className="w-4 h-4" /> : <Archive className="w-4 h-4" />}
                        </button>
                      </div>
                    )}
                  </div>
                )}
                 {isRealtimeActive && (
                   <div className="flex items-center space-x-1 px-2 py-0.5 bg-brand-teal/10 text-brand-teal rounded-full text-[8px] font-black uppercase tracking-widest border border-brand-teal/20 animate-pulse">
                     <Radio className="w-2.5 h-2.5" />
                     <span>LIVE</span>
                   </div>
                 )}
               </div>
             </div>
             <div className="flex flex-wrap items-center gap-4">
                {isMaster && (
                  <div className="flex items-center space-x-4">
                    <div className="flex items-center space-x-2 text-xs font-black text-gray-400 uppercase tracking-widest"><Filter className="w-4 h-4" /><span>篩選校區:</span></div>
                    <select className="bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl px-4 py-2 text-xs font-bold outline-none" value={selectedBranchFilter} onChange={(e)=>setSelectedBranchFilter(e.target.value)}>
                        <option value="All">全港校區</option>
                        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                )}
                {isMaster && (
                  <button 
                    onClick={() => {
                      if (selectedCompId && !selectedReorderCompIds.includes(selectedCompId)) {
                        setSelectedReorderCompIds(prev => [...prev, selectedCompId]);
                      }
                      setIsReorderModalOpen(true);
                    }}
                    className="px-5 py-2.5 bg-gradient-to-r from-indigo-600 to-brand-blue text-white rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-lg hover:brightness-110 transition-all active:scale-95 whitespace-nowrap"
                    title="多選比賽項目並依遞交次序重新排序比賽編號 (由 0001 起，前綴不變)"
                  >
                    <ArrowDownUp className="w-3.5 h-3.5" />
                    <span>重新排序比賽編號</span>
                    {selectedReorderCompIds.length > 0 && (
                      <span className="px-1.5 py-0.5 bg-white/25 rounded-md text-[9px] font-bold">
                        {selectedReorderCompIds.length}
                      </span>
                    )}
                  </button>
                )}
                {isMaster && (
                  <button 
                    onClick={() => {
                      setSelectedAnomalyIds(prefixAnomalies.map(a => a.regId));
                      setIsPrefixCheckModalOpen(true);
                    }}
                    className={`px-5 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-lg transition-all active:scale-95 whitespace-nowrap cursor-pointer ${
                      prefixAnomalies.length > 0 
                        ? 'bg-rose-600 hover:bg-rose-700 text-white animate-pulse' 
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    }`}
                    title="檢測所有學員之比賽編號是否符合所屬項目之官方前綴，並支援一鍵批量修復"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    <span>前綴檢測與修復</span>
                    {prefixAnomalies.length > 0 ? (
                      <span className="px-1.5 py-0.5 bg-white/25 rounded-md text-[9px] font-bold">
                        {prefixAnomalies.length} 異常
                      </span>
                    ) : (
                      <span className="px-1.5 py-0.5 bg-white/20 rounded-md text-[9px] font-bold">
                        正常
                      </span>
                    )}
                  </button>
                )}
                <button 
                  onClick={handleExportCSV} 
                  className="px-6 py-2.5 bg-gray-900 dark:bg-gray-100 text-white dark:text-gray-900 rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center gap-2 shadow-lg hover:bg-brand-blue hover:text-white transition-all active:scale-95"
                >
                  <Download className="w-4 h-4" />
                  <span>匯出名單</span>
                </button>
             </div>
          </div>

          {/* 前綴不符警報提示條 */}
          {isMaster && prefixAnomalies.length > 0 && (
            <div className="p-4 bg-gradient-to-r from-rose-500/15 via-red-500/15 to-rose-500/15 border-2 border-rose-500/30 rounded-3xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-lg animate-in slide-in-from-top-2">
              <div className="flex items-center space-x-3.5">
                <div className="p-2.5 bg-rose-600 text-white rounded-2xl shadow-sm flex-shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs font-black text-rose-900 dark:text-rose-200 flex items-center space-x-2">
                    <span>⚠️ 系統檢測到 {prefixAnomalies.length} 筆學生報名的比賽編號前綴與所屬比賽不符！</span>
                  </div>
                  <p className="text-[11px] text-rose-800/90 dark:text-rose-300/90 font-bold mt-0.5">
                    部分學員編號使用了其他賽事的前綴或無前綴，建議立即進行前綴修復以確保賽事計分與秩序統一。
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedAnomalyIds(prefixAnomalies.map(a => a.regId));
                  setIsPrefixCheckModalOpen(true);
                }}
                className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white font-black text-xs rounded-xl shadow-md transition-all flex items-center space-x-1.5 flex-shrink-0 self-end sm:self-auto cursor-pointer"
              >
                <Wrench className="w-4 h-4" />
                <span>查看並一鍵修復 ({prefixAnomalies.length})</span>
              </button>
            </div>
          )}

          <div className="bg-white dark:bg-dark-card rounded-[3rem] border-2 dark:border-dark-border shadow-2xl overflow-hidden">
             <div className="overflow-x-auto">
                <table className="w-full text-left">
                   <thead className="bg-gray-50/50 dark:bg-dark-bg/40 text-[10px] font-black text-gray-400 dark:text-gray-500 uppercase tracking-widest border-b-2 dark:border-dark-border">
                      <tr>
                         <th className="px-10 py-5">學員姓名</th>
                         <th className="px-10 py-5">詳細報名資料</th>
                         {isMaster && <th className="px-10 py-5">來源校區</th>}
                         <th className="px-10 py-5 text-center">報名狀態</th>
                         <th className="px-10 py-5 text-center">參考單號</th>
                         <th className="px-10 py-5 text-right">操作管理</th>
                      </tr>
                   </thead>
                   <tbody className="divide-y-2 divide-gray-100 dark:divide-dark-border">
                      {displayRegs.map(reg => {
                        const comp = competitions.find(c => c.id === reg.competitionId);
                        const anomalyInfo = isMaster ? prefixAnomalyMap.get(reg.id) : undefined;
                        const baseFee = comp?.fee || 0;
                        const extraFees = Object.entries(reg.fieldData).reduce((acc, [fid, val]) => {
                          const field = comp?.customFields.find(f => f.id === fid);
                          if (field?.type === 'tickbox' && val === 'true' && field.extraFee) {
                            return acc + field.extraFee;
                          }
                          return acc;
                        }, 0);
                        const totalFee = baseFee + extraFees;

                        return (
                          <tr key={reg.id} className="hover:bg-gray-50/30 dark:hover:bg-dark-bg/30 transition-colors group">
                            <td className="px-10 py-5">
                               <p className="font-black text-gray-900 dark:text-gray-100 text-sm">{reg.studentName}</p>
                               <div className="flex flex-wrap items-center gap-2 mt-1">
                                 <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tighter">單號: #{reg.id}</p>
                                 {anomalyInfo ? (
                                   <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/30 rounded-lg text-[8px] font-black uppercase tracking-wider">
                                     <span>編號: {reg.competitionNumber || '無'}</span>
                                     <span className="text-[8px] bg-rose-500/20 text-rose-700 dark:text-rose-300 px-1 py-0.2 rounded font-bold">⚠️ 前綴應為 {anomalyInfo.expectedPrefix}</span>
                                     {isMaster && (
                                       <button
                                         type="button"
                                         onClick={(e) => { e.stopPropagation(); handleRepairSinglePrefix(anomalyInfo); }}
                                         className="ml-1 px-1.5 py-0.5 bg-rose-600 hover:bg-rose-700 text-white rounded text-[8px] font-black transition-colors flex items-center gap-1 cursor-pointer active:scale-95 shadow-sm"
                                         title={`立即修復前綴為 ${anomalyInfo.suggestedNumber}`}
                                       >
                                         <Wrench className="w-2.5 h-2.5" />
                                         <span>修復為 {anomalyInfo.suggestedNumber}</span>
                                       </button>
                                     )}
                                   </span>
                                 ) : reg.competitionNumber ? (
                                   <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-brand-pink/10 text-brand-pink rounded text-[8px] font-black uppercase tracking-widest">
                                     <span>編號: {reg.competitionNumber}</span>
                                     {isMaster && (
                                       <button
                                         type="button"
                                         onClick={(e) => { e.stopPropagation(); handleQuickEditCompNumber(reg); }}
                                         className="p-0.5 hover:bg-brand-pink/20 rounded transition-colors text-brand-pink hover:scale-110 cursor-pointer"
                                         title="Master 點擊修改比賽編號"
                                       >
                                         <Edit3 className="w-2.5 h-2.5 inline" />
                                       </button>
                                     )}
                                   </span>
                                 ) : (
                                   isMaster && (
                                     <button
                                       type="button"
                                       onClick={(e) => { e.stopPropagation(); handleQuickEditCompNumber(reg); }}
                                       className="px-2 py-0.5 bg-gray-100 hover:bg-brand-pink/10 text-gray-400 hover:text-brand-pink rounded text-[8px] font-black uppercase tracking-widest border border-dashed border-gray-300 dark:border-dark-border transition-colors flex items-center gap-1 cursor-pointer"
                                       title="Master 設定比賽編號"
                                     >
                                       <PlusCircle className="w-2.5 h-2.5" />
                                       <span>自訂比賽編號</span>
                                     </button>
                                   )
                                 )}
                               </div>
                               {!selectedCompId && <p className="text-[9px] font-black text-brand-blue uppercase mt-1">項目: {comp?.title}</p>}
                               <div className="mt-1 flex items-center gap-2">
                                 <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">總費用: HKD {totalFee}</span>
                                 {extraFees > 0 && <span className="text-[8px] font-black text-brand-pink uppercase tracking-widest">(含額外費用 HKD {extraFees})</span>}
                               </div>
                            </td>
                            <td className="px-10 py-5">
                               <div className="flex flex-wrap gap-2">
                                 {Object.entries(reg.fieldData).map(([fid, val]) => {
                                   const field = comp?.customFields.find(f => f.id === fid);
                                   return (
                                     <div key={fid} className="px-2 py-1 bg-gray-100 dark:bg-dark-bg rounded-lg text-[9px] font-black border dark:border-dark-border">
                                       <span className="text-gray-400 uppercase mr-1">{field?.label || '未知欄位'}:</span>
                                       <span className="text-gray-700 dark:text-gray-300">
                                         {field?.type === 'tickbox' ? (val === 'true' ? '是' : '否') : val}
                                         {field?.type === 'tickbox' && val === 'true' && field.extraFee && field.extraFee > 0 && (
                                           <span className="ml-1 text-brand-pink"> (+$ {field.extraFee})</span>
                                         )}
                                       </span>
                                     </div>
                                   );
                                 })}
                                 {Object.keys(reg.fieldData).length === 0 && <span className="text-gray-300 italic text-[10px]">無額外資料</span>}
                               </div>
                            </td>
                            {isMaster && (<td className="px-10 py-5"><span className="text-[10px] font-black text-brand-blue uppercase">{branches.find(b => b.id === reg.branchId)?.name}</span></td>)}
                            <td className="px-10 py-5 text-center"><span className={`px-4 py-1.5 rounded-full text-[9px] font-black uppercase tracking-widest whitespace-nowrap ${getStatusStyle(reg.status)}`}>{reg.status === 'Pending' ? '待核准' : reg.status === 'Pending Payment' ? '待付款' : '報名完成'}</span></td>
                            <td className="px-10 py-5 text-center">{reg.referenceId ? (<span className="px-3 py-1 bg-brand-blue/5 border border-brand-blue/20 rounded-xl text-[10px] font-black text-brand-blue font-mono"><Hash className="w-2.5 h-2.5 inline mr-1" />{reg.referenceId}</span>) : <span className="text-[10px] font-black text-gray-300 dark:text-gray-600 italic opacity-50">尚未核准</span>}</td>
                            <td className="px-10 py-5 text-right">
                               <div className="flex items-center justify-end space-x-2">
                                  {anomalyInfo && isMaster && (
                                    <button 
                                      onClick={() => handleRepairSinglePrefix(anomalyInfo)} 
                                      className="p-2 text-rose-600 hover:text-white hover:bg-rose-600 rounded-xl transition-all" 
                                      title={`前綴不符！點擊修復為 ${anomalyInfo.suggestedNumber}`}
                                    >
                                      <Wrench className="w-4 h-4" />
                                    </button>
                                  )}
                                  {isMaster && (
                                    <button 
                                      onClick={() => handleQuickEditCompNumber(reg)} 
                                      className="p-2 text-gray-400 hover:text-brand-pink hover:bg-brand-pink/10 rounded-xl transition-all" 
                                      title="Master 修改比賽編號"
                                    >
                                      <Hash className="w-4 h-4" />
                                    </button>
                                  )}
                                  {(isMaster || reg.status === 'Pending') && (
                                    <button onClick={() => handleEditRegistration(reg)} className="p-2 text-gray-300 hover:text-brand-blue hover:bg-brand-blue/10 rounded-xl transition-all" title={isMaster ? "編輯報名資料與比賽編號" : "編輯報名資料"}><Edit3 className="w-4 h-4" /></button>
                                  )}
                                  {isMaster && reg.status === 'Pending' && (
                                    <button onClick={() => handleApproveRegistration(reg)} className="px-4 py-2 bg-brand-blue text-white rounded-xl text-[10px] font-black shadow-md active:scale-95 transition-all">核准並給單號</button>
                                  )}
                                  {isMaster && reg.status === 'Pending Payment' && (
                                    <div className="flex items-center space-x-2">
                                      <button onClick={() => handleRollbackRegistration(reg)} className="p-2 text-gray-300 hover:text-brand-yellow transition-all hover:rotate-[-45deg]" title="回溯至待核准"><RotateCcw className="w-4 h-4" /></button>
                                      <button onClick={() => handleEditReferenceId(reg)} className="p-2 text-gray-300 hover:text-brand-blue transition-all" title="修改參考單號"><Edit3 className="w-4 h-4" /></button>
                                      <button onClick={() => handleConfirmPayment(reg)} className="px-4 py-2 bg-brand-teal text-white rounded-xl text-[10px] font-black shadow-md active:scale-95 transition-all">確認收款</button>
                                    </div>
                                  )}
                                  {(isMaster || reg.status === 'Pending') && (
                                    <button onClick={() => handleDeleteRegistration(reg)} className="p-2 text-gray-300 hover:text-red-500 transition-colors" title={isMaster ? "永久刪除" : "撤回申請"}><Trash2 className="w-4 h-4" /></button>
                                  )}
                                  {reg.status === 'Registered' && <CheckCircle2 className="w-5 h-5 text-brand-teal" />}
                               </div>
                            </td>
                          </tr>
                        );
                      })}
                   </tbody>
                </table>
                {displayRegs.length === 0 && (<div className="py-24 text-center text-gray-300 dark:text-gray-700 font-black italic text-sm">目前尚無報名紀錄</div>)}
             </div>
          </div>
        </div>
      )}
      {/* --- Master 專用：批次重新排序比賽編號 Modal --- */}
      {isReorderModalOpen && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-6 bg-black/60 backdrop-blur-md animate-in fade-in duration-200">
          <div className="bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
            {/* Header */}
            <div className="p-6 md:p-8 border-b-2 dark:border-dark-border bg-gradient-to-r from-indigo-50/80 via-blue-50/50 to-transparent dark:from-indigo-950/20 dark:via-blue-950/10 flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-4">
                <div className="p-3 bg-gradient-to-tr from-indigo-600 to-brand-blue text-white rounded-2xl shadow-lg shadow-brand-blue/20">
                  <ArrowDownUp className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 tracking-tight">
                      批次重新排序比賽編號
                    </h3>
                    <span className="px-2.5 py-0.5 bg-brand-blue text-white rounded-lg text-[10px] font-black uppercase tracking-wider">
                      MASTER 專用
                    </span>
                    <span className="px-2 py-0.5 bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 rounded-lg text-[10px] font-bold">
                      按遞交次序 0001 起
                    </span>
                    <span className="px-2 py-0.5 bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 rounded-lg text-[10px] font-bold">
                      前綴保持不變
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-bold">
                    可一次過多選比賽（如比賽 A, B, C, D），系統將自動依學員報名遞交次序由 0001 起重新編排編號，並保留原本前綴。
                  </p>
                </div>
              </div>
              <button 
                onClick={() => {
                  if (!isExecutingReorder) setIsReorderModalOpen(false);
                }}
                disabled={isExecutingReorder}
                className="p-2.5 rounded-2xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-dark-bg transition-colors disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 custom-scrollbar">
              {/* Left Column: 選擇比賽項目 & 排序設定 */}
              <div className="lg:col-span-5 space-y-5 flex flex-col">
                {/* 項目選擇器 */}
                <div className="bg-white dark:bg-dark-bg p-4 rounded-3xl border-2 dark:border-dark-border shadow-sm flex flex-col space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <Trophy className="w-4 h-4 text-brand-blue" />
                      <span className="text-xs font-black uppercase tracking-wider text-gray-700 dark:text-gray-300">
                        1. 勾選欲重排的比賽項目
                      </span>
                    </div>
                    <span className="px-2 py-0.5 bg-brand-blue/10 text-brand-blue rounded-lg text-[10px] font-black">
                      已選 {selectedReorderCompIds.length} 個
                    </span>
                  </div>

                  {/* 搜尋與全選 */}
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-gray-400" />
                      <input 
                        type="text" 
                        placeholder="搜尋比賽名稱或前綴..." 
                        className="w-full pl-8 pr-3 py-2 bg-gray-50 dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none"
                        value={reorderSearchTerm}
                        onChange={(e) => setReorderSearchTerm(e.target.value)}
                      />
                    </div>
                    <button 
                      onClick={handleToggleSelectAllComps}
                      className="px-3 py-2 bg-gray-100 dark:bg-dark-card hover:bg-gray-200 dark:hover:bg-dark-border text-gray-700 dark:text-gray-300 rounded-xl text-[10px] font-black whitespace-nowrap transition-colors"
                    >
                      {competitions.filter(c => !c.isArchived).every(c => selectedReorderCompIds.includes(c.id)) ? '取消全選' : '全選項目'}
                    </button>
                  </div>

                  {/* 比賽清單 */}
                  <div className="max-h-52 overflow-y-auto space-y-1.5 custom-scrollbar pr-1">
                    {competitions
                      .filter(c => {
                        if (!reorderSearchTerm.trim()) return true;
                        const t = reorderSearchTerm.toLowerCase();
                        return c.title.toLowerCase().includes(t) || (c.prefix && c.prefix.toLowerCase().includes(t));
                      })
                      .map(comp => {
                        const isSelected = selectedReorderCompIds.includes(comp.id);
                        const compRegs = registrations.filter(r => r.competitionId === comp.id);
                        const connectedSharedIds = getConnectedSharedCompetitionIds(comp, competitions).filter(id => id !== comp.id);
                        const hasSharedPool = comp.isShared || connectedSharedIds.length > 0;

                        return (
                          <div 
                            key={comp.id}
                            onClick={() => {
                              setSelectedReorderCompIds(prev => 
                                isSelected ? prev.filter(id => id !== comp.id) : [...prev, comp.id]
                              );
                            }}
                            className={`p-2.5 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-2 ${
                              isSelected 
                                ? 'bg-brand-blue/5 dark:bg-brand-blue/10 border-brand-blue/40 shadow-sm' 
                                : 'bg-gray-50/50 dark:bg-dark-card/50 border-gray-100 dark:border-dark-border hover:bg-gray-100/50'
                            }`}
                          >
                            <div className="flex items-center space-x-2.5 min-w-0 flex-1">
                              <span className={`w-4 h-4 rounded-md flex items-center justify-center transition-all ${
                                isSelected ? 'bg-brand-blue text-white' : 'border border-gray-300 dark:border-gray-600'
                              }`}>
                                {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-black text-gray-800 dark:text-gray-200 truncate">
                                  {comp.title}
                                </p>
                                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                  {comp.prefix ? (
                                    <span className="px-1.5 py-0.2 bg-gray-200/60 dark:bg-dark-bg text-gray-600 dark:text-gray-300 rounded text-[9px] font-mono font-bold">
                                      前綴: {comp.prefix}
                                    </span>
                                  ) : (
                                    <span className="text-[9px] text-gray-400 italic">無前綴</span>
                                  )}
                                  <span className="text-[9px] text-gray-400 font-bold">
                                    {compRegs.length} 筆報名
                                  </span>
                                  {comp.isArchived && (
                                    <span className="px-1 py-0.2 bg-gray-200 text-gray-500 rounded text-[8px] font-bold">
                                      已封存
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            {hasSharedPool && (
                              <button 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAddConnectedSharedComps(comp.id);
                                }}
                                className="px-2 py-1 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 text-indigo-600 dark:text-indigo-300 rounded-lg text-[9px] font-black flex items-center gap-1 shrink-0 transition-colors"
                                title="一鍵加入該共用群組所有項目"
                              >
                                <Share2 className="w-2.5 h-2.5" />
                                <span>+共用群組</span>
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                </div>

                {/* 排序設定 */}
                <div className="bg-gray-50 dark:bg-dark-bg p-4 rounded-3xl border-2 dark:border-dark-border space-y-4">
                  <div className="flex items-center space-x-2">
                    <Sparkles className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <span className="text-xs font-black uppercase tracking-wider text-gray-700 dark:text-gray-300">
                      2. 排序規則與參數設定
                    </span>
                  </div>

                  {/* 模式選擇 */}
                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">
                      排序模式
                    </label>
                    <div className="grid grid-cols-1 gap-2">
                      <div 
                        onClick={() => setReorderMode('unified')}
                        className={`p-3 rounded-2xl border-2 cursor-pointer transition-all ${
                          reorderMode === 'unified'
                            ? 'bg-white dark:bg-dark-card border-brand-blue shadow-md'
                            : 'bg-white/40 dark:bg-dark-card/40 border-transparent hover:border-gray-200'
                        }`}
                      >
                        <div className="flex items-center space-x-2.5">
                          <input 
                            type="radio" 
                            name="reorderMode" 
                            checked={reorderMode === 'unified'} 
                            onChange={() => setReorderMode('unified')} 
                            className="text-brand-blue" 
                          />
                          <span className="text-xs font-black text-gray-900 dark:text-gray-100">
                            跨項目合併統一排序（推薦）
                          </span>
                        </div>
                        <p className="text-[10px] text-gray-500 dark:text-gray-400 font-bold mt-1 pl-6">
                          選取的比賽（如 A, B, C, D）所有學員依遞交時間混合統一排 0001, 0002...，各項目各自前綴保持不變。
                        </p>
                      </div>

                      <div 
                        onClick={() => setReorderMode('perCompetition')}
                        className={`p-3 rounded-2xl border-2 cursor-pointer transition-all ${
                          reorderMode === 'perCompetition'
                            ? 'bg-white dark:bg-dark-card border-brand-blue shadow-md'
                            : 'bg-white/40 dark:bg-dark-card/40 border-transparent hover:border-gray-200'
                        }`}
                      >
                        <div className="flex items-center space-x-2.5">
                          <input 
                            type="radio" 
                            name="reorderMode" 
                            checked={reorderMode === 'perCompetition'} 
                            onChange={() => setReorderMode('perCompetition')} 
                            className="text-brand-blue" 
                          />
                          <span className="text-xs font-black text-gray-900 dark:text-gray-100">
                            各項目獨立重新排序
                          </span>
                        </div>
                        <p className="text-[10px] text-gray-500 dark:text-gray-400 font-bold mt-1 pl-6">
                          選取的各項目各自按其遞交次序，分別從 0001 起重新編號（例如 A 由 0001 起，B 亦由 0001 起）。
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* 起始序號與位數 */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">
                        起始序號
                      </label>
                      <input 
                        type="number" 
                        min={1} 
                        className="w-full mt-1 px-3 py-2 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none"
                        value={reorderStartSeq}
                        onChange={(e) => setReorderStartSeq(Math.max(1, parseInt(e.target.value) || 1))}
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 ml-1">
                        補零位數
                      </label>
                      <select 
                        className="w-full mt-1 px-3 py-2 bg-white dark:bg-dark-card border dark:border-dark-border rounded-xl text-xs font-bold outline-none"
                        value={reorderPadLength}
                        onChange={(e) => setReorderPadLength(parseInt(e.target.value))}
                      >
                        <option value={3}>3 位 (如 001)</option>
                        <option value={4}>4 位 (如 0001，預設)</option>
                        <option value={5}>5 位 (如 00001)</option>
                      </select>
                    </div>
                  </div>

                  {/* 同一學員共用序號選項 */}
                  {reorderMode === 'unified' && (
                    <div 
                      onClick={() => setShareSameNumberForSameStudent(!shareSameNumberForSameStudent)}
                      className="p-3 bg-white dark:bg-dark-card rounded-2xl border dark:border-dark-border cursor-pointer flex items-start space-x-2.5 transition-all hover:border-brand-blue/40"
                    >
                      <span className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center shrink-0 transition-all ${
                        shareSameNumberForSameStudent ? 'bg-brand-blue text-white' : 'border border-gray-300 dark:border-gray-600'
                      }`}>
                        {shareSameNumberForSameStudent && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                      <div>
                        <p className="text-xs font-black text-gray-800 dark:text-gray-200">
                          同一學員跨項目沿用同一數字序號
                        </p>
                        <p className="text-[10px] text-gray-400 font-bold mt-0.5">
                          若同一學員報名了多個所選比賽，沿用其最先遞交的流水序號（前綴依各比賽各自維持不變）。預設關閉（每筆報名獨立順序流水編號）。
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: 實時預覽與統計 */}
              <div className="lg:col-span-7 flex flex-col space-y-4">
                {/* 統計摘要卡片 */}
                <div className="grid grid-cols-3 gap-3">
                  <div className="p-3.5 bg-brand-blue/5 dark:bg-brand-blue/10 border border-brand-blue/20 rounded-2xl text-center">
                    <p className="text-[10px] font-black uppercase text-brand-blue tracking-wider">選定比賽</p>
                    <p className="text-xl font-black text-brand-blue mt-0.5">{selectedReorderCompIds.length} <span className="text-xs">項</span></p>
                  </div>
                  <div className="p-3.5 bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/40 rounded-2xl text-center">
                    <p className="text-[10px] font-black uppercase text-indigo-600 dark:text-indigo-400 tracking-wider">涉及報名</p>
                    <p className="text-xl font-black text-indigo-600 dark:text-indigo-300 mt-0.5">{plannedRenumbering.length} <span className="text-xs">人次</span></p>
                  </div>
                  <div className="p-3.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/40 rounded-2xl text-center">
                    <p className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400 tracking-wider">預計更新編號</p>
                    <p className="text-xl font-black text-emerald-600 dark:text-emerald-300 mt-0.5">
                      {plannedRenumbering.filter(i => i.oldNumber !== i.newNumber).length} <span className="text-xs">筆</span>
                    </p>
                  </div>
                </div>

                {/* 實時預覽清單 */}
                <div className="flex-1 bg-white dark:bg-dark-bg border-2 dark:border-dark-border rounded-3xl overflow-hidden flex flex-col shadow-sm">
                  <div className="p-3.5 bg-gray-50 dark:bg-dark-card border-b dark:border-dark-border flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <FileText className="w-4 h-4 text-brand-teal" />
                      <span className="text-xs font-black text-gray-800 dark:text-gray-200">
                        重新排序即時預覽（按遞交次序）
                      </span>
                    </div>
                    <span className="text-[10px] text-gray-400 font-bold">
                      共 {plannedRenumbering.length} 筆
                    </span>
                  </div>

                  <div className="flex-1 overflow-y-auto max-h-96 custom-scrollbar">
                    {plannedRenumbering.length > 0 ? (
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 bg-gray-100/90 dark:bg-dark-card/90 backdrop-blur-sm text-[9px] font-black text-gray-400 uppercase tracking-wider border-b dark:border-dark-border z-10">
                          <tr>
                            <th className="px-3.5 py-2.5">次序 / 遞交時間</th>
                            <th className="px-3.5 py-2.5">學員姓名</th>
                            <th className="px-3.5 py-2.5">比賽項目</th>
                            <th className="px-3.5 py-2.5 text-center">原有編號</th>
                            <th className="px-3.5 py-2.5 text-center">排序後新編號</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y dark:divide-dark-border">
                          {plannedRenumbering.map((item, idx) => {
                            const isChanged = item.oldNumber !== item.newNumber;
                            return (
                              <tr key={item.regId} className="hover:bg-gray-50/60 dark:hover:bg-dark-card/40 transition-colors">
                                <td className="px-3.5 py-2.5 font-mono text-[10px] text-gray-500 whitespace-nowrap">
                                  <span className="font-bold text-gray-700 dark:text-gray-300 mr-1.5">#{idx + 1}</span>
                                  <span>{item.createdAt ? item.createdAt.substring(0, 16) : '無時間'}</span>
                                </td>
                                <td className="px-3.5 py-2.5 font-black text-gray-900 dark:text-gray-100 whitespace-nowrap">
                                  {item.studentName}
                                  {item.isSharedReused && (
                                    <span className="ml-1.5 px-1.5 py-0.2 bg-purple-50 text-purple-600 rounded text-[8px] font-bold">
                                      同人同號
                                    </span>
                                  )}
                                </td>
                                <td className="px-3.5 py-2.5 max-w-[140px] truncate text-[11px] text-gray-600 dark:text-gray-300 font-bold">
                                  {item.compTitle}
                                </td>
                                <td className="px-3.5 py-2.5 text-center font-mono text-[11px] text-gray-400 whitespace-nowrap">
                                  {item.oldNumber}
                                </td>
                                <td className="px-3.5 py-2.5 text-center whitespace-nowrap">
                                  <span className={`px-2.5 py-1 rounded-lg text-xs font-black font-mono inline-flex items-center gap-1 ${
                                    isChanged 
                                      ? 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900/50' 
                                      : 'bg-gray-100 text-gray-500 dark:bg-dark-card dark:text-gray-400'
                                  }`}>
                                    {item.newNumber}
                                    {isChanged && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      <div className="h-64 flex flex-col items-center justify-center text-gray-400 space-y-2 p-6 text-center">
                        <ArrowDownUp className="w-10 h-10 opacity-30 text-brand-blue" />
                        <p className="text-xs font-black">
                          {selectedReorderCompIds.length === 0 
                            ? '請在左側勾選 1 個或多個比賽項目' 
                            : '所選比賽項目目前尚無報名資料可重新排序'}
                        </p>
                        <p className="text-[10px] text-gray-400 max-w-xs">
                          選取比賽後，系統會自動按遞交次序計算新編號（由 0001 起，前綴保持不變）並在此即時預覽。
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="p-6 border-t-2 dark:border-dark-border bg-gray-50/50 dark:bg-dark-card/50 flex flex-col sm:flex-row items-center justify-between gap-4 shrink-0">
              <div className="w-full sm:w-auto">
                {isExecutingReorder && reorderProgress ? (
                  <div className="space-y-1.5 w-full sm:w-64">
                    <div className="flex justify-between text-[10px] font-black text-gray-500">
                      <span>正在更新雲端編號...</span>
                      <span>{reorderProgress.current} / {reorderProgress.total}</span>
                    </div>
                    <div className="w-full h-2 bg-gray-200 dark:bg-dark-bg rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-gradient-to-r from-indigo-500 to-brand-blue transition-all duration-300"
                        style={{ width: `${(reorderProgress.current / Math.max(1, reorderProgress.total)) * 100}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                    {plannedRenumbering.length > 0 ? (
                      <>
                        共選取 <span className="text-brand-blue font-black">{selectedReorderCompIds.length}</span> 個項目，
                        預計更新 <span className="text-emerald-600 font-black">{plannedRenumbering.filter(i => i.oldNumber !== i.newNumber).length}</span> 筆學員編號
                      </>
                    ) : (
                      '請先選擇比賽項目'
                    )}
                  </p>
                )}
              </div>

              <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
                <button 
                  onClick={() => setIsReorderModalOpen(false)}
                  disabled={isExecutingReorder}
                  className="px-6 py-3 rounded-2xl text-xs font-black text-gray-500 hover:bg-gray-200/50 dark:hover:bg-dark-bg transition-colors disabled:opacity-40"
                >
                  取消關閉
                </button>
                <button 
                  onClick={handleExecuteReorder}
                  disabled={isExecutingReorder || plannedRenumbering.length === 0}
                  className="px-7 py-3 bg-gradient-to-r from-indigo-600 to-brand-blue text-white rounded-2xl text-xs font-black shadow-lg shadow-brand-blue/30 hover:brightness-110 active:scale-95 transition-all disabled:opacity-40 flex items-center gap-2"
                >
                  {isExecutingReorder ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>正在執行重新編號...</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownUp className="w-4 h-4" />
                      <span>
                        確認執行重新排序
                        {plannedRenumbering.filter(i => i.oldNumber !== i.newNumber).length > 0 && 
                          ` (${plannedRenumbering.filter(i => i.oldNumber !== i.newNumber).length} 筆變更)`
                        }
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- Master 專用：比賽編號前綴檢測與修復中心 Modal --- */}
      {isPrefixCheckModalOpen && (() => {
        const filteredAnomalies = prefixAnomalies.filter(item => {
          if (prefixModalCompFilter !== 'All' && item.competitionId !== prefixModalCompFilter) return false;
          if (prefixModalSearch.trim()) {
            const q = prefixModalSearch.toLowerCase();
            const matchName = item.studentName.toLowerCase().includes(q);
            const matchComp = item.competitionTitle.toLowerCase().includes(q);
            const matchNum = item.currentNumber.toLowerCase().includes(q);
            const matchBranch = item.branchName.toLowerCase().includes(q);
            if (!matchName && !matchComp && !matchNum && !matchBranch) return false;
          }
          return true;
        });

        return (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-6 bg-black/60 backdrop-blur-md animate-in fade-in duration-200">
            <div className="bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-[2.5rem] shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
              {/* Header */}
              <div className="p-6 md:p-8 border-b-2 dark:border-dark-border bg-gradient-to-r from-rose-50/80 via-red-50/50 to-transparent dark:from-rose-950/20 dark:via-red-950/10 flex items-center justify-between shrink-0">
                <div className="flex items-center space-x-4">
                  <div className="p-3 bg-gradient-to-tr from-rose-600 to-red-500 text-white rounded-2xl shadow-lg shadow-rose-500/20">
                    <Wrench className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <h3 className="text-xl font-black text-gray-900 dark:text-gray-100 tracking-tight">
                        比賽編號前綴檢測與修復中心
                      </h3>
                      <span className="px-2.5 py-0.5 bg-rose-600 text-white rounded-lg text-[10px] font-black uppercase tracking-wider">
                        Master 專屬工具
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 font-bold">
                      自動檢查每名學員之比賽編號是否遵循該賽事設定的官方前綴（例如 VEX-、ROBO-），避免跨項目重覆或遺留舊前綴。
                    </p>
                  </div>
                </div>
                <button 
                  onClick={() => setIsPrefixCheckModalOpen(false)}
                  className="p-2.5 rounded-2xl hover:bg-gray-200/50 dark:hover:bg-dark-bg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Filter and stats row */}
              <div className="p-4 md:p-6 border-b dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/40 flex flex-wrap items-center justify-between gap-4 shrink-0">
                <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="搜尋學員姓名、校區或編號..."
                      className="w-full pl-9 pr-4 py-2.5 bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-rose-500 transition-colors"
                      value={prefixModalSearch}
                      onChange={(e) => setPrefixModalSearch(e.target.value)}
                    />
                  </div>
                  <select
                    value={prefixModalCompFilter}
                    onChange={(e) => setPrefixModalCompFilter(e.target.value)}
                    className="px-4 py-2.5 bg-white dark:bg-dark-card border-2 border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold outline-none focus:border-rose-500"
                  >
                    <option value="All">所有比賽項目 ({competitions.length})</option>
                    {competitions.map(c => (
                      <option key={c.id} value={c.id}>{c.title} (前綴: {c.prefix || '未設定'})</option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedAnomalyIds.length === filteredAnomalies.length) {
                        setSelectedAnomalyIds([]);
                      } else {
                        setSelectedAnomalyIds(filteredAnomalies.map(a => a.regId));
                      }
                    }}
                    className="px-3 py-2 bg-white dark:bg-dark-card hover:bg-gray-100 dark:hover:bg-dark-bg text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-dark-border rounded-xl text-xs font-black transition-colors cursor-pointer"
                  >
                    {selectedAnomalyIds.length === filteredAnomalies.length && filteredAnomalies.length > 0 ? '取消全選' : '全選篩選項目'}
                  </button>
                  <div className="px-3 py-2 bg-rose-500/10 text-rose-600 dark:text-rose-400 rounded-xl text-xs font-black border border-rose-500/20">
                    檢測到 {prefixAnomalies.length} 筆異常 (已選 {selectedAnomalyIds.length} 筆)
                  </div>
                </div>
              </div>

              {/* Execution progress */}
              {isExecutingPrefixRepair && prefixRepairProgress && (
                <div className="px-6 py-3 bg-rose-50 dark:bg-rose-950/30 border-b border-rose-200 dark:border-rose-900 shrink-0">
                  <div className="flex items-center justify-between text-xs font-black text-rose-700 dark:text-rose-300 mb-1.5">
                    <span className="flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      正在更新雲端資料庫編號...
                    </span>
                    <span>{prefixRepairProgress.current} / {prefixRepairProgress.total}</span>
                  </div>
                  <div className="w-full bg-rose-200 dark:bg-rose-900/50 rounded-full h-2 overflow-hidden">
                    <div 
                      className="bg-rose-600 h-full rounded-full transition-all duration-200"
                      style={{ width: `${(prefixRepairProgress.current / prefixRepairProgress.total) * 100}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Table of anomalies */}
              <div className="flex-1 overflow-y-auto custom-scrollbar p-6">
                {filteredAnomalies.length === 0 ? (
                  <div className="py-24 text-center space-y-3">
                    <div className="w-16 h-16 bg-emerald-100 dark:bg-emerald-950/50 text-emerald-600 rounded-3xl mx-auto flex items-center justify-center">
                      <CheckCircle2 className="w-8 h-8" />
                    </div>
                    <h4 className="text-lg font-black text-gray-800 dark:text-gray-200">
                      {prefixAnomalies.length === 0 ? '太棒了！所有比賽項目的學員編號前綴均完全正確' : '目前篩選條件下無符合的異常項目'}
                    </h4>
                    <p className="text-xs text-gray-400 font-bold max-w-md mx-auto">
                      {prefixAnomalies.length === 0 
                        ? '所有學員的比賽編號皆嚴格對應各比賽設定之官方前綴，無需進行任何修復。' 
                        : '您可以切換比賽項目或清除搜尋關鍵字以檢視其他項目的檢測結果。'}
                    </p>
                  </div>
                ) : (
                  <div className="border-2 dark:border-dark-border rounded-2xl overflow-hidden bg-white dark:bg-dark-card shadow-sm">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-gray-50/80 dark:bg-dark-bg/60 text-[10px] font-black text-gray-400 uppercase tracking-wider border-b dark:border-dark-border">
                        <tr>
                          <th className="p-3 w-10 text-center">
                            <input
                              type="checkbox"
                              checked={filteredAnomalies.length > 0 && selectedAnomalyIds.length === filteredAnomalies.length}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedAnomalyIds(filteredAnomalies.map(a => a.regId));
                                } else {
                                  setSelectedAnomalyIds([]);
                                }
                              }}
                              className="rounded text-rose-600 focus:ring-rose-500 cursor-pointer"
                            />
                          </th>
                          <th className="p-3">學員姓名 & 校區</th>
                          <th className="p-3">所屬比賽項目</th>
                          <th className="p-3">官方預期前綴</th>
                          <th className="p-3">當前異常編號</th>
                          <th className="p-3">修復目標編號 (可微調)</th>
                          <th className="p-3 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y dark:divide-dark-border font-bold">
                        {filteredAnomalies.map(item => {
                          const isChecked = selectedAnomalyIds.includes(item.regId);
                          const currentVal = customEditedNumbers[item.regId] ?? item.suggestedNumber;

                          return (
                            <tr key={item.regId} className={`hover:bg-rose-50/30 dark:hover:bg-rose-950/10 transition-colors ${isChecked ? 'bg-rose-50/20 dark:bg-rose-950/5' : ''}`}>
                              <td className="p-3 text-center">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedAnomalyIds(prev => [...prev, item.regId]);
                                    } else {
                                      setSelectedAnomalyIds(prev => prev.filter(id => id !== item.regId));
                                    }
                                  }}
                                  className="rounded text-rose-600 focus:ring-rose-500 cursor-pointer"
                                />
                              </td>
                              <td className="p-3">
                                <div className="font-black text-gray-900 dark:text-gray-100">{item.studentName}</div>
                                <div className="text-[10px] text-gray-400">{item.branchName} · #{item.regId}</div>
                              </td>
                              <td className="p-3">
                                <span className="text-gray-800 dark:text-gray-200 font-bold">{item.competitionTitle}</span>
                              </td>
                              <td className="p-3">
                                <span className="px-2 py-0.5 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 rounded font-mono font-black text-[11px] border border-emerald-300 dark:border-emerald-800">
                                  {item.expectedPrefix}
                                </span>
                              </td>
                              <td className="p-3">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="px-2 py-0.5 bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 rounded font-mono font-black text-[11px] border border-rose-300 dark:border-rose-800">
                                    {item.currentNumber}
                                  </span>
                                  <span className="text-[9px] text-rose-500 font-bold">
                                    {item.reason === 'wrong_prefix' ? '(前綴不符)' : item.reason === 'missing_prefix' ? '(無前綴)' : '(未排號)'}
                                  </span>
                                </div>
                              </td>
                              <td className="p-3">
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    value={currentVal}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setCustomEditedNumbers(prev => ({ ...prev, [item.regId]: val }));
                                    }}
                                    className="w-36 px-2.5 py-1.5 bg-gray-50 dark:bg-dark-bg border-2 border-rose-200 dark:border-rose-900/60 focus:border-rose-500 rounded-lg font-mono font-black text-xs text-gray-900 dark:text-gray-100 outline-none"
                                  />
                                  {currentVal !== item.suggestedNumber && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setCustomEditedNumbers(prev => {
                                          const next = { ...prev };
                                          delete next[item.regId];
                                          return next;
                                        });
                                      }}
                                      className="text-[9px] text-gray-400 hover:text-gray-600 underline"
                                    >
                                      重置
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td className="p-3 text-right">
                                <button
                                  type="button"
                                  disabled={isExecutingPrefixRepair}
                                  onClick={() => handleRepairSinglePrefix(item, currentVal)}
                                  className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white rounded-lg text-xs font-black transition-all shadow-sm flex items-center gap-1 ml-auto disabled:opacity-40 cursor-pointer"
                                >
                                  <Wrench className="w-3 h-3" />
                                  <span>修復</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="p-6 border-t-2 dark:border-dark-border bg-gray-50/50 dark:bg-dark-bg/50 flex flex-col sm:flex-row items-center justify-between gap-4 shrink-0">
                <p className="text-xs font-bold text-gray-500 dark:text-gray-400">
                  {selectedAnomalyIds.length > 0 ? (
                    <>已選取 <span className="text-rose-600 font-black">{selectedAnomalyIds.length}</span> 筆異常，點擊右側按鈕將自動批次寫入雲端。</>
                  ) : (
                    <>請勾選欲修復的學員項目（或點擊「全選篩選項目」一鍵修復）。</>
                  )}
                </p>
                <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
                  <button
                    type="button"
                    onClick={() => setIsPrefixCheckModalOpen(false)}
                    disabled={isExecutingPrefixRepair}
                    className="px-5 py-2.5 rounded-xl text-xs font-black text-gray-500 hover:bg-gray-200/50 dark:hover:bg-dark-bg transition-colors disabled:opacity-40 cursor-pointer"
                  >
                    關閉
                  </button>
                  <button
                    type="button"
                    disabled={isExecutingPrefixRepair || selectedAnomalyIds.length === 0}
                    onClick={() => {
                      const targets = prefixAnomalies.filter(a => selectedAnomalyIds.includes(a.regId));
                      handleBatchRepairPrefixes(targets);
                    }}
                    className="px-6 py-2.5 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white rounded-xl text-xs font-black shadow-lg shadow-rose-600/30 transition-all disabled:opacity-40 flex items-center gap-2 cursor-pointer"
                  >
                    {isExecutingPrefixRepair ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>正在批量修復中...</span>
                      </>
                    ) : (
                      <>
                        <Wrench className="w-4 h-4" />
                        <span>一鍵修復選定編號 ({selectedAnomalyIds.length})</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default CompetitionApps;
