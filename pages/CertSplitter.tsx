import React, { useState, useRef } from 'react';
import { 
  FileUp, 
  FileSpreadsheet, 
  FileArchive, 
  CheckCircle2, 
  AlertTriangle, 
  Download, 
  Calendar, 
  Play, 
  Trash2, 
  Loader2, 
  FolderArchive,
  Info,
  Check,
  Building,
  Settings
} from 'lucide-react';
import { User, UserRole } from '../types';
import * as XLSX from 'xlsx';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';

interface CertSplitterProps {
  user: User;
  notify: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void;
}

interface ParsedRow {
  campus: string;
  project: string;
  student: string;
  [key: string]: string;
}

interface GeneratedZip {
  campus: string;
  zipName: string;
  studentCount: number;
  blob: Blob;
  fileSizeStr: string;
}

export default function CertSplitter({ user, notify }: CertSplitterProps) {
  // Permission check: Only main branch Master is allowed
  const isAuthorized = user.role === UserRole.MASTER && user.branchId === 'main';

  // State
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState<number>(0);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvData, setCsvData] = useState<ParsedRow[]>([]);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  
  // Column mapping states
  const [campusCol, setCampusCol] = useState<string>('');
  const [projectCol, setProjectCol] = useState<string>('');
  const [studentCol, setStudentCol] = useState<string>('');

  // Certificate settings
  const [certType, setCertType] = useState<'stem' | 'roborobo' | 'custom'>('stem');
  const [customCertName, setCustomCertName] = useState<string>('AI電子證書');
  const [customDate, setCustomDate] = useState<string>(() => {
    const today = new Date();
    const dd = String(today.getDate()).padStart(2, '0');
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const yyyy = today.getFullYear();
    return `${dd}${mm}${yyyy}`;
  });

  // Processing state
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [processProgress, setProcessProgress] = useState<{ current: number; total: number; text: string }>({
    current: 0,
    total: 0,
    text: ''
  });
  const [generatedZips, setGeneratedZips] = useState<GeneratedZip[]>([]);

  // Drag and drop states
  const [pdfDragActive, setPdfDragActive] = useState<boolean>(false);
  const [csvDragActive, setCsvDragActive] = useState<boolean>(false);

  // File Inputs references
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);

  if (!isAuthorized) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center animate-in fade-in" id="unauthorized-view">
        <div className="w-16 h-16 bg-red-100 dark:bg-red-950/30 rounded-2xl flex items-center justify-center text-red-500 dark:text-red-400 mb-6 border border-red-200 dark:border-red-900/30 shadow-sm">
          <AlertTriangle className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-black text-gray-900 dark:text-white tracking-tight mb-2">權限不足</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 max-w-md font-medium leading-relaxed">
          此功能「電子證書拆分與打包」僅限<b>總校校長 (Master of Main Branch)</b>使用。請切換適當帳號。
        </p>
      </div>
    );
  }

  // Handle PDF Upload
  const handlePdfUpload = async (file: File) => {
    if (file.type !== 'application/pdf') {
      notify('請上傳 PDF 格式的證書檔案', 'error');
      return;
    }
    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
      const pageCount = pdfDoc.getPageCount();
      
      setPdfFile(file);
      setPdfPageCount(pageCount);
      setGeneratedZips([]); // Reset generated files
      notify(`PDF 讀取成功，共 ${pageCount} 頁`, 'success');
    } catch (err: any) {
      console.error(err);
      notify('讀取 PDF 失敗，可能檔案已損壞或受密碼保護', 'error');
    }
  };

  // Handle CSV/Excel Upload
  const handleCsvUpload = (file: File) => {
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (!['csv', 'xlsx', 'xls'].includes(extension || '')) {
      notify('請上傳 .csv, .xlsx 或 .xls 檔案格式', 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const bstr = e.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const firstSheetName = wb.SheetNames[0];
        const ws = wb.Sheets[firstSheetName];
        
        // Read raw json with custom header matching
        const data: any[] = XLSX.utils.sheet_to_json(ws, { defval: '' });
        
        if (data.length === 0) {
          notify('名單檔案中未偵測到任何數據', 'error');
          return;
        }

        // Get all keys (headers)
        const headers = Object.keys(data[0]);
        setCsvHeaders(headers);

        // Try to auto-map columns
        const campusKey = headers.find(h => h.includes('分校') || h === 'campus') || headers[0] || '';
        const projectKey = headers.find(h => h.includes('項目') || h.includes('課程') || h === 'project') || headers[1] || '';
        const studentKey = headers.find(h => h.includes('學生') || h.includes('姓名') || h === 'student' || h === 'name') || headers[2] || '';

        setCampusCol(campusKey);
        setProjectCol(projectKey);
        setStudentCol(studentKey);

        const parsedRows = data.map(item => ({
          campus: String(item[campusKey] || '').trim(),
          project: String(item[projectKey] || '').trim(),
          student: String(item[studentKey] || '').trim(),
          ...item
        }));

        setCsvFile(file);
        setCsvData(parsedRows);
        setGeneratedZips([]); // Reset generated files
        notify(`名單載入成功，共 ${parsedRows.length} 筆學員數據`, 'success');
      } catch (err) {
        console.error(err);
        notify('解析名單檔案失敗', 'error');
      }
    };
    reader.readAsBinaryString(file);
  };

  // Update mapping manually
  const remapColumns = (newCampusCol: string, newProjectCol: string, newStudentCol: string) => {
    setCampusCol(newCampusCol);
    setProjectCol(newProjectCol);
    setStudentCol(newStudentCol);

    const parsedRows = csvData.map(item => ({
      ...item,
      campus: String(item[newCampusCol] || '').trim(),
      project: String(item[newProjectCol] || '').trim(),
      student: String(item[newStudentCol] || '').trim()
    }));
    setCsvData(parsedRows);
  };

  // Delete/Clear state
  const clearFiles = () => {
    setPdfFile(null);
    setPdfPageCount(0);
    setCsvFile(null);
    setCsvData([]);
    setCsvHeaders([]);
    setGeneratedZips([]);
  };

  // Get active date suffix string
  const getZipSuffix = () => {
    if (certType === 'stem') return 'STEM電子證書';
    if (certType === 'roborobo') return 'RoboRobo電子證書';
    return `${customCertName.trim()}`;
  };

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = 2;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
  };

  // Main Processing Function (Splits PDF page-by-page, adds to campus zip)
  const processCertificates = async () => {
    if (!pdfFile || !csvFile) {
      notify('請先上傳 PDF 證書與 CSV/Excel 名單檔案', 'warning');
      return;
    }

    setIsProcessing(true);
    setGeneratedZips([]);

    try {
      // 1. Read source PDF
      setProcessProgress({ current: 0, total: pdfPageCount, text: '正在讀取 PDF 證書檔案...' });
      const arrayBuffer = await pdfFile.arrayBuffer();
      const srcDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
      const totalPages = srcDoc.getPageCount();

      // 2. Prepare group map by Campus
      // Each campus will map to an array of files: { name: string, bytes: Uint8Array }
      const campusFilesMap: { [campus: string]: { name: string; bytes: Uint8Array }[] } = {};

      const limit = Math.min(totalPages, csvData.length);
      
      for (let i = 0; i < limit; i++) {
        setProcessProgress({ 
          current: i + 1, 
          total: totalPages, 
          text: `正在拆分並轉換第 ${i + 1} 頁 PDF (${csvData[i].student})...` 
        });

        // Split current page to a new PDF document
        const newDoc = await PDFDocument.create();
        const [copiedPage] = await newDoc.copyPages(srcDoc, [i]);
        newDoc.addPage(copiedPage);
        const pdfBytes = await newDoc.save();

        const row = csvData[i];
        const campus = row.campus || '未分類分校';
        const project = row.project || '證書項目';
        const student = row.student || `學生_${i + 1}`;

        // Name format: 分校_項目名稱_學生姓名_電子證書_DDMMYYYY.pdf
        const targetPdfName = `${campus}_${project}_${student}_電子證書_${customDate}.pdf`;

        if (!campusFilesMap[campus]) {
          campusFilesMap[campus] = [];
        }
        campusFilesMap[campus].push({
          name: targetPdfName,
          bytes: pdfBytes
        });

        // Micro-yield to keep browser responsive
        if (i % 5 === 0) {
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      }

      setProcessProgress({ 
        current: limit, 
        total: totalPages, 
        text: '正在打包各分校 ZIP 檔案...' 
      });

      // 3. Build ZIPs using jszip
      const results: GeneratedZip[] = [];
      const campusList = Object.keys(campusFilesMap);

      for (let j = 0; j < campusList.length; j++) {
        const campusName = campusList[j];
        const files = campusFilesMap[campusName];
        
        const zip = new JSZip();
        files.forEach(f => {
          zip.file(f.name, f.bytes);
        });

        const zipBlob = await zip.generateAsync({ type: 'blob' });
        
        // Name format: 分校_證書類型_DDMMYYYY.zip
        const suffix = getZipSuffix();
        const zipName = `${campusName}_${suffix}_${customDate}.zip`;

        results.push({
          campus: campusName,
          zipName,
          studentCount: files.length,
          blob: zipBlob,
          fileSizeStr: formatBytes(zipBlob.size)
        });
      }

      setGeneratedZips(results);
      notify(`大功告成！成功分割打包 ${results.length} 個分校的證書檔案`, 'success');
    } catch (err: any) {
      console.error(err);
      notify(`處理失敗: ${err.message || err}`, 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  // Download a single ZIP
  const downloadZip = (zip: GeneratedZip) => {
    const url = URL.createObjectURL(zip.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = zip.zipName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Download ALL ZIPs sequentially (or offer master zip)
  const downloadAllZips = async () => {
    if (generatedZips.length === 0) return;
    
    // If only one, download directly
    if (generatedZips.length === 1) {
      downloadZip(generatedZips[0]);
      return;
    }

    notify('正在為您打包下載全部 ZIP...', 'info');
    
    // Let's create a MASTER ZIP that contains all the individual campus ZIP files!
    // This is super elegant, robust and avoids pop-up blockers entirely!
    try {
      const masterZip = new JSZip();
      generatedZips.forEach(z => {
        masterZip.file(z.zipName, z.blob);
      });

      const masterBlob = await masterZip.generateAsync({ type: 'blob' });
      const masterName = `全部分校_電子證書打包_${customDate}.zip`;
      
      const url = URL.createObjectURL(masterBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = masterName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      notify('合併大壓縮包已成功下載！', 'success');
    } catch (err) {
      console.error(err);
      notify('合併打包下載失敗，正嘗試逐一自動下載...', 'warning');
      // Fallback: download each with delay
      generatedZips.forEach((z, index) => {
        setTimeout(() => {
          downloadZip(z);
        }, index * 800);
      });
    }
  };

  // Drag and Drop Handlers for PDF
  const handlePdfDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setPdfDragActive(true);
    } else if (e.type === 'dragleave') {
      setPdfDragActive(false);
    }
  };

  const handlePdfDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setPdfDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handlePdfUpload(e.dataTransfer.files[0]);
    }
  };

  // Drag and Drop Handlers for CSV
  const handleCsvDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setCsvDragActive(true);
    } else if (e.type === 'dragleave') {
      setCsvDragActive(false);
    }
  };

  const handleCsvDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCsvDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleCsvUpload(e.dataTransfer.files[0]);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 md:p-8 space-y-6 animate-in fade-in max-w-7xl mx-auto w-full" id="cert-splitter-panel">
      {/* Upper header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 dark:border-dark-border pb-6">
        <div>
          <div className="flex items-center gap-2 text-brand-teal text-xs font-black uppercase tracking-[0.2em] mb-1">
            <FolderArchive className="w-4 h-4" />
            <span>總校專屬工具</span>
          </div>
          <h1 className="text-2xl md:text-3xl font-black text-gray-900 dark:text-white tracking-tight">
            電子證書自動拆分與打包
          </h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 font-medium mt-1">
            上傳大 PDF 證書檔案及學員 Excel 名單，由系統在瀏覽器本地安全地拆分成個人 PDF 證書，並按分校打包成 ZIP 壓縮檔。
          </p>
        </div>

        <div className="flex items-center gap-2 bg-brand-teal/5 border border-brand-teal/10 rounded-2xl px-4 py-2.5 shrink-0 self-start md:self-auto">
          <Building className="w-4 h-4 text-brand-teal" />
          <div className="text-left">
            <div className="text-[10px] text-gray-400 font-bold uppercase tracking-widest leading-none">授權帳號</div>
            <div className="text-xs font-black text-brand-teal leading-normal">校長 • 總校主要控制端</div>
          </div>
        </div>
      </div>

      {/* Main layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left column: Setup & Uploads */}
        <div className="lg:col-span-1 space-y-6">
          {/* Card 1: Configuration */}
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-6 shadow-sm space-y-5">
            <h2 className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
              <Settings className="w-4 h-4 text-brand-blue" />
              <span>證書打包參數設定</span>
            </h2>

            {/* Type selector */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-gray-500 dark:text-gray-400">證書項目預設類型</label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setCertType('stem')}
                  className={`py-2 px-3 rounded-xl border-2 text-[11px] font-black tracking-tight transition-all text-center ${
                    certType === 'stem'
                      ? 'bg-brand-blue/10 border-brand-blue text-brand-blue'
                      : 'bg-gray-50 dark:bg-dark-bg border-gray-100 dark:border-dark-border text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-dark-border'
                  }`}
                >
                  STEM
                </button>
                <button
                  type="button"
                  onClick={() => setCertType('roborobo')}
                  className={`py-2 px-3 rounded-xl border-2 text-[11px] font-black tracking-tight transition-all text-center ${
                    certType === 'roborobo'
                      ? 'bg-brand-blue/10 border-brand-blue text-brand-blue'
                      : 'bg-gray-50 dark:bg-dark-bg border-gray-100 dark:border-dark-border text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-dark-border'
                  }`}
                >
                  RoboRobo
                </button>
                <button
                  type="button"
                  onClick={() => setCertType('custom')}
                  className={`py-2 px-3 rounded-xl border-2 text-[11px] font-black tracking-tight transition-all text-center ${
                    certType === 'custom'
                      ? 'bg-brand-blue/10 border-brand-blue text-brand-blue'
                      : 'bg-gray-50 dark:bg-dark-bg border-gray-100 dark:border-dark-border text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-dark-border'
                  }`}
                >
                  自訂
                </button>
              </div>
            </div>

            {/* Custom Input */}
            {certType === 'custom' && (
              <div className="space-y-1.5 animate-in slide-in-from-top-2 duration-200">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">輸入自訂證書類型名稱</label>
                <input
                  type="text"
                  value={customCertName}
                  onChange={(e) => setCustomCertName(e.target.value)}
                  placeholder="例如: 智能AI證書"
                  className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-bold focus:outline-none focus:ring-2 focus:ring-brand-blue"
                />
              </div>
            )}

            {/* Suffix Date Parameter */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-gray-400" />
                <span>檔名結尾日期 (DDMMYYYY)</span>
              </label>
              <input
                type="text"
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
                maxLength={8}
                placeholder="例如: 15072026"
                className="w-full px-4 py-2 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-xl text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-brand-blue"
              />
            </div>
          </div>

          {/* Card 2: Upload inputs */}
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-6 shadow-sm space-y-6">
            <h2 className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
              <FileUp className="w-4 h-4 text-brand-teal" />
              <span>上傳來源檔案</span>
            </h2>

            {/* 1. PDF Drag-Drop */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">1. PDF 證書合集檔案 (.pdf)</label>
                {pdfFile && (
                  <span className="text-[10px] bg-brand-teal/10 text-brand-teal px-2 py-0.5 rounded-full font-black">
                    已載入 {pdfPageCount} 頁
                  </span>
                )}
              </div>
              
              <div
                onDragEnter={handlePdfDrag}
                onDragOver={handlePdfDrag}
                onDragLeave={handlePdfDrag}
                onDrop={handlePdfDrop}
                onClick={() => pdfInputRef.current?.click()}
                className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all flex flex-col items-center justify-center min-h-[140px] ${
                  pdfDragActive 
                    ? 'border-brand-teal bg-brand-teal/5' 
                    : pdfFile 
                    ? 'border-brand-teal/30 bg-brand-teal/5' 
                    : 'border-gray-200 dark:border-dark-border hover:border-gray-300 dark:hover:border-dark-border/80 hover:bg-gray-50 dark:hover:bg-dark-bg'
                }`}
              >
                <input
                  type="file"
                  ref={pdfInputRef}
                  onChange={(e) => e.target.files?.[0] && handlePdfUpload(e.target.files[0])}
                  accept=".pdf"
                  className="hidden"
                />
                
                {pdfFile ? (
                  <>
                    <CheckCircle2 className="w-8 h-8 text-brand-teal mb-2 animate-bounce" />
                    <p className="text-xs font-black text-gray-900 dark:text-white break-all max-w-[200px]">
                      {pdfFile.name}
                    </p>
                    <p className="text-[10px] text-gray-400 mt-1">
                      {formatBytes(pdfFile.size)} • 按此重新上傳
                    </p>
                  </>
                ) : (
                  <>
                    <FileUp className="w-8 h-8 text-gray-400 mb-2" />
                    <p className="text-xs font-black text-gray-700 dark:text-gray-300">
                      拖放或點擊上傳 PDF 檔案
                    </p>
                    <p className="text-[10px] text-gray-400 mt-1">
                      請確保 PDF 單頁排版與 CSV 行數一致
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* 2. CSV/Excel Drag-Drop */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-gray-500 dark:text-gray-400">2. 學員 Excel/CSV 名單 (.xlsx, .csv)</label>
                {csvFile && (
                  <span className="text-[10px] bg-brand-blue/10 text-brand-blue px-2 py-0.5 rounded-full font-black">
                    已載入 {csvData.length} 行
                  </span>
                )}
              </div>

              <div
                onDragEnter={handleCsvDrag}
                onDragOver={handleCsvDrag}
                onDragLeave={handleCsvDrag}
                onDrop={handleCsvDrop}
                onClick={() => csvInputRef.current?.click()}
                className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all flex flex-col items-center justify-center min-h-[140px] ${
                  csvDragActive 
                    ? 'border-brand-blue bg-brand-blue/5' 
                    : csvFile 
                    ? 'border-brand-blue/30 bg-brand-blue/5' 
                    : 'border-gray-200 dark:border-dark-border hover:border-gray-300 dark:hover:border-dark-border/80 hover:bg-gray-50 dark:hover:bg-dark-bg'
                }`}
              >
                <input
                  type="file"
                  ref={csvInputRef}
                  onChange={(e) => e.target.files?.[0] && handleCsvUpload(e.target.files[0])}
                  accept=".csv, .xlsx, .xls"
                  className="hidden"
                />

                {csvFile ? (
                  <>
                    <FileSpreadsheet className="w-8 h-8 text-brand-blue mb-2 animate-bounce" />
                    <p className="text-xs font-black text-gray-900 dark:text-white break-all max-w-[200px]">
                      {csvFile.name}
                    </p>
                    <p className="text-[10px] text-gray-400 mt-1">
                      {formatBytes(csvFile.size)} • 按此重新上傳
                    </p>
                  </>
                ) : (
                  <>
                    <FileSpreadsheet className="w-8 h-8 text-gray-400 mb-2" />
                    <p className="text-xs font-black text-gray-700 dark:text-gray-300">
                      拖放或點擊上傳 CSV/Excel 名單
                    </p>
                    <p className="text-[10px] text-gray-400 mt-1">
                      須包含「分校」、「項目名稱」、「學生姓名」
                    </p>
                  </>
                )}
              </div>
            </div>

            {/* Clear Button */}
            {(pdfFile || csvFile) && (
              <button
                onClick={clearFiles}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-red-200 dark:border-red-950/40 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/10 text-xs font-black transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                <span>清空已選檔案</span>
              </button>
            )}
          </div>
        </div>

        {/* Center / Right columns: Mapping verification & Processing */}
        <div className="lg:col-span-2 space-y-6">
          {/* Card 3: Mapping Verification Dashboard */}
          <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-6 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <h2 className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
                <Info className="w-4 h-4 text-brand-blue" />
                <span>拆分對應與欄位對齊</span>
              </h2>

              {/* Status banner */}
              {pdfFile && csvFile && (
                <div className="flex items-center gap-2">
                  {pdfPageCount === csvData.length ? (
                    <div className="flex items-center gap-1 text-[11px] font-black text-green-500 bg-green-500/10 px-3 py-1 rounded-full border border-green-500/20">
                      <Check className="w-3.5 h-3.5" />
                      <span>頁數與名單筆數完全吻合 ({pdfPageCount})</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 text-[11px] font-black text-amber-500 bg-amber-500/10 px-3 py-1 rounded-full border border-amber-500/20">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>頁數與名單不一致: PDF {pdfPageCount} 頁 vs 名單 {csvData.length} 筆</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {csvFile && csvHeaders.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-gray-50 dark:bg-dark-bg p-4 rounded-xl border border-gray-100 dark:border-dark-border animate-in fade-in duration-200">
                <div className="space-y-1">
                  <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider block">1. 篩選「分校」欄位</span>
                  <select
                    value={campusCol}
                    onChange={(e) => remapColumns(e.target.value, projectCol, studentCol)}
                    className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold p-1.5 focus:ring-1 focus:ring-brand-blue focus:outline-none"
                  >
                    {csvHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>

                <div className="space-y-1">
                  <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider block">2. 篩選「項目名稱」欄位</span>
                  <select
                    value={projectCol}
                    onChange={(e) => remapColumns(campusCol, e.target.value, studentCol)}
                    className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold p-1.5 focus:ring-1 focus:ring-brand-blue focus:outline-none"
                  >
                    {csvHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>

                <div className="space-y-1">
                  <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider block">3. 篩選「學生姓名」欄位</span>
                  <select
                    value={studentCol}
                    onChange={(e) => remapColumns(campusCol, projectCol, e.target.value)}
                    className="w-full bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-lg text-xs font-bold p-1.5 focus:ring-1 focus:ring-brand-blue focus:outline-none"
                  >
                    {csvHeaders.map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>
              </div>
            )}

            {/* Setup instructions & placeholders */}
            {!pdfFile || !csvFile ? (
              <div className="flex flex-col items-center justify-center py-12 text-center border-2 border-dashed border-gray-100 dark:border-dark-border rounded-2xl text-gray-400 dark:text-gray-500">
                <Info className="w-8 h-8 mb-2" />
                <p className="text-xs font-bold max-w-sm">請於左側上傳 PDF 證書檔案及 Excel 名單，系統將自動進行欄位對接並產生拆分預覽清單。</p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="overflow-x-auto border border-gray-100 dark:border-dark-border rounded-xl">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-gray-50 dark:bg-dark-bg border-b border-gray-100 dark:border-dark-border text-[11px] font-black uppercase text-gray-400 tracking-wider">
                        <th className="px-4 py-2.5 text-center w-12">PDF 頁碼</th>
                        <th className="px-4 py-2.5">名單對應分校</th>
                        <th className="px-4 py-2.5">證書項目名稱</th>
                        <th className="px-4 py-2.5">學生姓名</th>
                        <th className="px-4 py-2.5">產出電子檔名</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 dark:divide-dark-border text-xs">
                      {csvData.slice(0, 5).map((row, index) => {
                        const targetPdfName = `${row.campus}_${row.project}_${row.student}_電子證書_${customDate}.pdf`;
                        const isOutOfPdfRange = index >= pdfPageCount;
                        return (
                          <tr 
                            key={index} 
                            className={`font-medium ${isOutOfPdfRange ? 'bg-red-50/30 dark:bg-red-950/10 text-red-500' : 'text-gray-700 dark:text-gray-300'}`}
                          >
                            <td className="px-4 py-2 text-center font-mono font-bold">#{index + 1}</td>
                            <td className="px-4 py-2 font-black">{row.campus || <span className="text-red-400">(空白)</span>}</td>
                            <td className="px-4 py-2 text-gray-500 dark:text-gray-400">{row.project || <span className="text-red-400">(空白)</span>}</td>
                            <td className="px-4 py-2 font-bold">{row.student || <span className="text-red-400">(空白)</span>}</td>
                            <td className="px-4 py-2 font-mono text-[10px] text-brand-teal max-w-[200px] truncate" title={targetPdfName}>
                              {targetPdfName}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {csvData.length > 5 && (
                  <p className="text-[10px] text-gray-400 text-center font-bold uppercase tracking-wider">
                    — 僅預覽前 5 筆數據。其餘 {csvData.length - 5} 筆學員證書將於執行時同步處理 —
                  </p>
                )}

                {/* Big Action Button */}
                <div className="flex justify-end pt-2">
                  <button
                    onClick={processCertificates}
                    disabled={isProcessing}
                    className="flex items-center justify-center gap-2 px-6 py-3 bg-brand-blue text-white rounded-xl text-sm font-black tracking-wider shadow-md shadow-brand-blue/10 hover:bg-brand-blue/90 hover:shadow-brand-blue/20 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isProcessing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>正在分割證書...</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-4 h-4" />
                        <span>開始執行拆分打包</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Processing and Results State */}
          {isProcessing && (
            <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-6 shadow-sm space-y-4 animate-pulse">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-gray-900 dark:text-white uppercase tracking-wider">執行進度</span>
                <span className="text-xs font-mono font-bold text-brand-blue">
                  {processProgress.current} / {processProgress.total} 頁
                </span>
              </div>
              <div className="w-full bg-gray-100 dark:bg-dark-bg rounded-full h-2">
                <div 
                  className="bg-brand-blue h-2 rounded-full transition-all duration-300"
                  style={{ width: `${(processProgress.current / (processProgress.total || 1)) * 100}%` }}
                ></div>
              </div>
              <p className="text-xs font-bold text-gray-500 dark:text-gray-400 text-center">
                {processProgress.text}
              </p>
            </div>
          )}

          {generatedZips.length > 0 && (
            <div className="bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border rounded-2xl p-6 shadow-sm space-y-6 animate-in slide-in-from-bottom-4 duration-300" id="generated-zips-panel">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-black text-gray-900 dark:text-white uppercase tracking-wider flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-green-500" />
                    <span>成功產出的分校 ZIP 壓縮檔</span>
                  </h2>
                  <p className="text-[11px] text-gray-400 font-medium mt-0.5">
                    系統已按「分校」將個人電子證書打包。您可以按分校下載，或一鍵下載全部。
                  </p>
                </div>

                <button
                  onClick={downloadAllZips}
                  className="flex items-center justify-center gap-2 px-4 py-2 bg-green-500 hover:bg-green-600 text-white rounded-xl text-xs font-black tracking-wide shadow-sm transition-all shrink-0"
                >
                  <Download className="w-4 h-4" />
                  <span>下載全部 (合併壓縮包)</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {generatedZips.map((zip) => (
                  <div 
                    key={zip.campus} 
                    className="flex items-center justify-between p-4 bg-gray-50 dark:bg-dark-bg border border-gray-100 dark:border-dark-border rounded-2xl hover:border-brand-blue/30 dark:hover:border-brand-blue/30 transition-all group"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-brand-blue/5 border border-brand-blue/10 flex items-center justify-center text-brand-blue shrink-0">
                        <FileArchive className="w-5 h-5 group-hover:scale-110 transition-transform" />
                      </div>
                      <div className="min-w-0">
                        <h4 className="text-xs font-black text-gray-900 dark:text-white truncate">
                          {zip.campus} ({zip.studentCount} 筆證書)
                        </h4>
                        <p className="text-[10px] text-gray-400 truncate mt-0.5" title={zip.zipName}>
                          {zip.fileSizeStr} • {zip.zipName}
                        </p>
                      </div>
                    </div>

                    <button
                      onClick={() => downloadZip(zip)}
                      className="p-2 bg-white dark:bg-dark-card border border-gray-100 dark:border-dark-border text-gray-500 dark:text-gray-400 hover:text-brand-blue dark:hover:text-brand-blue hover:bg-brand-blue/5 rounded-xl transition-all shadow-sm"
                      title={`下載 ${zip.campus} 的證書打包 ZIP`}
                    >
                      <Download className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
