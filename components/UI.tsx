
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, X, AlertCircle, CheckCircle, Info, Calendar as CalendarIcon, ChevronLeft, ChevronRight, RefreshCw, Copy } from 'lucide-react';

export const CustomSelect: React.FC<{
  options: { value: string; label: string }[];
  value: string;
  onChange: (val: string) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}> = ({ options, value, onChange, label, placeholder, className = "" }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, width: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const selectedOption = options.find(o => o.value === value);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isOutsideTrigger = containerRef.current && !containerRef.current.contains(target);
      const isOutsidePortal = portalRef.current && !portalRef.current.contains(target);
      
      if (isOutsideTrigger && isOutsidePortal) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const updateCoords = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      const menuHeight = 256; // max-h-64
      
      if (spaceBelow < menuHeight && spaceAbove > spaceBelow) {
        setCoords({
          top: rect.top - menuHeight - 8,
          left: rect.left,
          width: rect.width
        });
      } else {
        setCoords({
          top: rect.bottom + 8,
          left: rect.left,
          width: rect.width
        });
      }
    }
  };

  useEffect(() => {
    if (isOpen) {
      updateCoords();
    }
  }, [isOpen]);

  // Handle scroll to reposition or close
  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener('scroll', updateCoords, true);
    window.addEventListener('resize', updateCoords);
    return () => {
      window.removeEventListener('scroll', updateCoords, true);
      window.removeEventListener('resize', updateCoords);
    };
  }, [isOpen]);

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      {label && <label className="block text-[11px] font-black uppercase tracking-[0.1em] text-gray-500 dark:text-gray-400 mb-2.5 ml-1">{label}</label>}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full flex items-center justify-between px-5 py-3.5 bg-gray-50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl text-sm focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue outline-none transition-all font-bold dark:text-gray-100 shadow-sm hover-lift ${isOpen ? 'ring-4 ring-brand-blue/5 border-brand-blue' : ''}`}
      >
        <span className={selectedOption ? "text-gray-900 dark:text-gray-100" : "text-gray-400 dark:text-gray-600"}>
          {selectedOption ? selectedOption.label : (placeholder || "請選擇...")}
        </span>
        <ChevronDown className={`w-5 h-5 text-gray-400 transition-transform duration-300 ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      {isOpen && createPortal(
        <div 
          ref={portalRef}
          style={{ 
            position: 'fixed', 
            top: coords.top, 
            left: coords.left, 
            width: coords.width,
            zIndex: 9999 
          }}
          className="bg-white/95 dark:bg-dark-card/95 backdrop-blur-2xl border border-white/20 dark:border-dark-border rounded-[2rem] shadow-2xl max-h-64 overflow-y-auto py-3 animate-in fade-in slide-in-from-top-2 custom-scrollbar"
        >
          {options.length > 0 ? options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => { onChange(opt.value); setIsOpen(false); }}
              className={`w-full text-left px-6 py-3 text-[14px] transition-colors ${value === opt.value ? 'bg-brand-blue text-white font-black' : 'text-gray-700 dark:text-gray-300 hover:bg-brand-blue/5 font-bold'}`}
            >
              {opt.label}
            </button>
          )) : (
            <div className="px-6 py-4 text-xs font-bold text-gray-400 italic">暫無選項</div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

export const CustomDateTimePicker: React.FC<{
  value: string;
  onChange: (val: string) => void;
  label?: string;
}> = ({ value, onChange, label }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  
  const parseDateTime = (str: string) => {
    if (!str) return new Date();
    const [datePart, timePart] = str.split(' ');
    const dateParts = datePart.split('/');
    if (dateParts.length === 3) {
      const d = parseInt(dateParts[0]);
      const m = parseInt(dateParts[1]);
      const y = parseInt(dateParts[2]);
      const date = new Date(y, m - 1, d);
      if (timePart) {
        const [h, min] = timePart.split(':');
        date.setHours(parseInt(h), parseInt(min));
      } else {
        date.setHours(0, 0, 0, 0);
      }
      return date;
    }
    return new Date();
  };

  const now = value ? parseDateTime(value) : new Date();
  const [viewDate, setViewDate] = useState(new Date(now.getFullYear(), now.getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState(now);
  const [selectedTime, setSelectedTime] = useState(`${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`);
  const [pickerMode, setPickerMode] = useState<'calendar' | 'month' | 'year'>('calendar');

  useEffect(() => {
    const d = value ? parseDateTime(value) : new Date();
    setSelectedDate(d);
    setViewDate(new Date(d.getFullYear(), d.getMonth(), 1));
    setSelectedTime(`${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`);
  }, [value]);

  const daysInMonth = new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 0).getDate();
  const startDay = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1).getDay();

  const updateValue = (date: Date, time: string) => {
    const formattedDate = `${date.getDate().toString().padStart(2, '0')}/${(date.getMonth() + 1).toString().padStart(2, '0')}/${date.getFullYear()}`;
    onChange(`${formattedDate} ${time}`);
  };

  const handleDaySelect = (day: number) => {
    const newDate = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
    setSelectedDate(newDate);
    updateValue(newDate, selectedTime);
  };

  const handleMonthSelect = (month: number) => {
    setViewDate(new Date(viewDate.getFullYear(), month, 1));
    setPickerMode('calendar');
  };

  const handleYearSelect = (year: number) => {
    setViewDate(new Date(year, viewDate.getMonth(), 1));
    setPickerMode('month');
  };

  const handleTimeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newTime = e.target.value;
    setSelectedTime(newTime);
    updateValue(selectedDate, newTime);
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (containerRef.current && !containerRef.current.contains(target) && portalRef.current && !portalRef.current.contains(target)) {
        setIsOpen(false);
        setPickerMode('calendar');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const updateCoords = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      const pickerHeight = 450; // estimated height for DateTimePicker
      
      if (spaceBelow < pickerHeight && spaceAbove > spaceBelow) {
        setCoords({
          top: Math.max(8, rect.top - pickerHeight - 8),
          left: rect.left
        });
      } else {
        setCoords({
          top: rect.bottom + 8,
          left: rect.left
        });
      }
    }
  };

  useEffect(() => {
    if (isOpen) {
      updateCoords();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener('scroll', updateCoords, true);
    window.addEventListener('resize', updateCoords);
    return () => {
      window.removeEventListener('scroll', updateCoords, true);
      window.removeEventListener('resize', updateCoords);
    };
  }, [isOpen]);

  return (
    <div className="relative" ref={containerRef}>
      {label && <label className="block text-[11px] font-black uppercase tracking-[0.1em] text-gray-500 dark:text-gray-400 mb-2.5 ml-1">{label}</label>}
      <div 
        ref={triggerRef}
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center space-x-4 px-5 py-3.5 bg-gray-50/80 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl cursor-pointer hover:bg-white dark:hover:bg-dark-card hover:border-brand-blue transition-all group shadow-sm hover-lift"
      >
        <CalendarIcon className="w-5 h-5 text-gray-400 group-hover:text-brand-blue transition-colors" />
        <span className={`text-sm font-bold flex-1 ${value ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400'}`}>
          {value || "選擇日期與時間..."}
        </span>
      </div>

      {isOpen && createPortal(
        <div 
          ref={portalRef}
          style={{ position: 'fixed', top: coords.top, left: coords.left, zIndex: 9999 }}
          className="mt-3 bg-white/95 dark:bg-dark-card/95 backdrop-blur-2xl border border-white/20 dark:border-dark-border rounded-[2.5rem] shadow-2xl p-7 w-80 animate-in fade-in slide-in-from-top-2"
        >
          {pickerMode === 'calendar' ? (
            <>
              <div className="flex items-center justify-between mb-6">
                <button onClick={() => setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() - 1, 1))} className="p-2.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl dark:text-gray-300 transition-colors">
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-1 cursor-pointer hover:text-brand-blue transition-colors" onClick={() => setPickerMode('year')}>
                  <span className="font-black text-base text-gray-900 dark:text-gray-100">{viewDate.getFullYear()}年 {viewDate.getMonth() + 1}月</span>
                  <ChevronDown className="w-4 h-4" />
                </div>
                <button onClick={() => setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 1))} className="p-2.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl dark:text-gray-300 transition-colors">
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center mb-2">
                {['日','一','二','三','四','五','六'].map((d, dIdx) => (
                  <div key={`dt-picker-day-hdr-${d}-${dIdx}`} className="text-[11px] font-black text-gray-400 dark:text-gray-600 uppercase py-1">{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5 mb-6">
                {Array.from({ length: startDay }).map((_, i) => <div key={`dt-empty-${i}`} />)}
                {Array.from({ length: daysInMonth }).map((_, i) => {
                  const day = i + 1;
                  const isSelected = selectedDate.getDate() === day && selectedDate.getMonth() === viewDate.getMonth() && selectedDate.getFullYear() === viewDate.getFullYear();
                  const isToday = new Date().getDate() === day && new Date().getMonth() === viewDate.getMonth() && new Date().getFullYear() === viewDate.getFullYear();
                  return (
                    <button
                      key={`dt-day-${viewDate.getFullYear()}-${viewDate.getMonth()}-${day}`}
                      type="button"
                      onClick={() => handleDaySelect(day)}
                      className={`aspect-square flex items-center justify-center text-sm font-bold rounded-2xl transition-all ${
                        isSelected ? 'bg-brand-blue text-white shadow-xl scale-110' : 
                        isToday ? 'text-brand-blue bg-brand-blue/5 border border-brand-blue/20' : 'hover:bg-brand-blue/10 dark:hover:bg-brand-blue/20 text-gray-700 dark:text-gray-300'
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>

              <div className="pt-4 border-t dark:border-dark-border">
                <label className="block text-[10px] font-black uppercase tracking-widest text-gray-400 mb-2 ml-1">時間設定</label>
                <input 
                  type="time" 
                  value={selectedTime} 
                  onChange={handleTimeChange}
                  className="w-full px-4 py-3 bg-gray-50 dark:bg-dark-bg border-2 border-gray-100 dark:border-dark-border rounded-xl font-bold text-sm outline-none focus:border-brand-blue transition-all"
                />
              </div>
            </>
          ) : pickerMode === 'month' ? (
            <div className="space-y-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-black text-gray-900 dark:text-gray-100">選擇月份 ({viewDate.getFullYear()})</h3>
                <button onClick={() => setPickerMode('calendar')} className="text-xs font-black text-brand-blue uppercase tracking-widest">返回日曆</button>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {Array.from({ length: 12 }).map((_, i) => (
                  <button
                    key={`dt-month-${viewDate.getFullYear()}-${i}`}
                    onClick={() => handleMonthSelect(i)}
                    className={`py-3 rounded-xl text-sm font-bold transition-all ${viewDate.getMonth() === i ? 'bg-brand-blue text-white' : 'hover:bg-brand-blue/10 dark:text-gray-300'}`}
                  >
                    {i + 1}月
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-black text-gray-900 dark:text-gray-100">選擇年份</h3>
                <button onClick={() => setPickerMode('calendar')} className="text-xs font-black text-brand-blue uppercase tracking-widest">返回日曆</button>
              </div>
              <div className="grid grid-cols-3 gap-3 max-h-64 overflow-y-auto custom-scrollbar p-1">
                {Array.from({ length: 121 }).map((_, i) => {
                  const year = new Date().getFullYear() + 10 - i;
                  return (
                    <button
                      key={`dt-year-${year}-${i}`}
                      onClick={() => handleYearSelect(year)}
                      className={`py-3 rounded-xl text-sm font-bold transition-all ${viewDate.getFullYear() === year ? 'bg-brand-blue text-white' : 'hover:bg-brand-blue/10 dark:text-gray-300'}`}
                    >
                      {year}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

export const CustomDatePicker: React.FC<{
  value: string;
  onChange: (val: string) => void;
  label?: string;
}> = ({ value, onChange, label }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  
  const parseDate = (str: string) => {
    if (!str) return new Date();
    const parts = str.split('/');
    if (parts.length === 3) {
      const d = parseInt(parts[0]);
      const m = parseInt(parts[1]);
      const y = parseInt(parts[2]);
      return new Date(y, m - 1, d);
    }
    return new Date();
  };

  const now = value ? parseDate(value) : new Date();
  const [viewDate, setViewDate] = useState(new Date(now.getFullYear(), now.getMonth(), 1));
  const [selectedDate, setSelectedDate] = useState(now);
  const [pickerMode, setPickerMode] = useState<'calendar' | 'month' | 'year'>('calendar');

  // Sync with prop changes
  useEffect(() => {
    const d = value ? parseDate(value) : new Date();
    setSelectedDate(d);
    setViewDate(new Date(d.getFullYear(), d.getMonth(), 1));
  }, [value]);

  const daysInMonth = new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 0).getDate();
  const startDay = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1).getDay();

  const handleDaySelect = (day: number) => {
    const newDate = new Date(viewDate.getFullYear(), viewDate.getMonth(), day);
    setSelectedDate(newDate);
    const formatted = `${day.toString().padStart(2, '0')}/${(viewDate.getMonth() + 1).toString().padStart(2, '0')}/${viewDate.getFullYear()}`;
    onChange(formatted);
    setIsOpen(false);
  };

  const handleMonthSelect = (month: number) => {
    setViewDate(new Date(viewDate.getFullYear(), month, 1));
    setPickerMode('calendar');
  };

  const handleYearSelect = (year: number) => {
    setViewDate(new Date(year, viewDate.getMonth(), 1));
    setPickerMode('month');
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isOutsideTrigger = containerRef.current && !containerRef.current.contains(target);
      const isOutsidePortal = portalRef.current && !portalRef.current.contains(target);
      
      if (isOutsideTrigger && isOutsidePortal) {
        setIsOpen(false);
        setPickerMode('calendar');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const updateCoords = () => {
    if (triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const spaceAbove = rect.top;
      const pickerHeight = 400; // estimated height
      
      if (spaceBelow < pickerHeight && spaceAbove > spaceBelow) {
        setCoords({
          top: Math.max(8, rect.top - pickerHeight - 8),
          left: rect.left
        });
      } else {
        setCoords({
          top: rect.bottom + 8,
          left: rect.left
        });
      }
    }
  };

  useEffect(() => {
    if (isOpen) {
      updateCoords();
    }
  }, [isOpen]);

  // Handle scroll to reposition
  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener('scroll', updateCoords, true);
    window.addEventListener('resize', updateCoords);
    return () => {
      window.removeEventListener('scroll', updateCoords, true);
      window.removeEventListener('resize', updateCoords);
    };
  }, [isOpen]);

  return (
    <div className="relative" ref={containerRef}>
      {label && <label className="block text-[11px] font-black uppercase tracking-[0.1em] text-gray-500 dark:text-gray-400 mb-2.5 ml-1">{label}</label>}
      <div 
        ref={triggerRef}
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center space-x-4 px-5 py-3.5 bg-gray-50/80 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl cursor-pointer hover:bg-white dark:hover:bg-dark-card hover:border-brand-blue transition-all group shadow-sm hover-lift"
      >
        <CalendarIcon className="w-5 h-5 text-gray-400 group-hover:text-brand-blue transition-colors" />
        <span className={`text-sm font-bold flex-1 ${value ? 'text-gray-900 dark:text-gray-100' : 'text-gray-400'}`}>
          {value || "選擇日期..."}
        </span>
      </div>

      {isOpen && createPortal(
        <div 
          ref={portalRef}
          style={{ 
            position: 'fixed', 
            top: coords.top, 
            left: coords.left, 
            zIndex: 9999 
          }}
          className="mt-3 bg-white/95 dark:bg-dark-card/95 backdrop-blur-2xl border border-white/20 dark:border-dark-border rounded-[2.5rem] shadow-2xl p-7 w-80 animate-in fade-in slide-in-from-top-2"
        >
          {pickerMode === 'calendar' ? (
            <>
              <div className="flex items-center justify-between mb-6">
                <button onClick={() => setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() - 1, 1))} className="p-2.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl dark:text-gray-300 transition-colors">
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-1 cursor-pointer hover:text-brand-blue transition-colors" onClick={() => setPickerMode('year')}>
                  <span className="font-black text-base text-gray-900 dark:text-gray-100">{viewDate.getFullYear()}年 {viewDate.getMonth() + 1}月</span>
                  <ChevronDown className="w-4 h-4" />
                </div>
                <button onClick={() => setViewDate(new Date(viewDate.getFullYear(), viewDate.getMonth() + 1, 1))} className="p-2.5 hover:bg-gray-100 dark:hover:bg-dark-bg rounded-xl dark:text-gray-300 transition-colors">
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>

              <div className="grid grid-cols-7 gap-1 text-center mb-2">
                {['日','一','二','三','四','五','六'].map((d, dIdx) => (
                  <div key={`dp-day-hdr-${d}-${dIdx}`} className="text-[11px] font-black text-gray-400 dark:text-gray-600 uppercase py-1">{d}</div>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {Array.from({ length: startDay }).map((_, i) => <div key={`dp-empty-${i}`} />)}
                {Array.from({ length: daysInMonth }).map((_, i) => {
                  const day = i + 1;
                  const isSelected = selectedDate.getDate() === day && selectedDate.getMonth() === viewDate.getMonth() && selectedDate.getFullYear() === viewDate.getFullYear();
                  const isToday = new Date().getDate() === day && new Date().getMonth() === viewDate.getMonth() && new Date().getFullYear() === viewDate.getFullYear();
                  
                  return (
                    <button
                      key={`dp-day-${viewDate.getFullYear()}-${viewDate.getMonth()}-${day}`}
                      type="button"
                      onClick={() => handleDaySelect(day)}
                      className={`aspect-square flex items-center justify-center text-sm font-bold rounded-2xl transition-all ${
                        isSelected ? 'bg-brand-blue text-white shadow-xl scale-110' : 
                        isToday ? 'text-brand-blue bg-brand-blue/5 border border-brand-blue/20' : 'hover:bg-brand-blue/10 dark:hover:bg-brand-blue/20 text-gray-700 dark:text-gray-300'
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
            </>
          ) : pickerMode === 'month' ? (
            <div className="space-y-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-black text-gray-900 dark:text-gray-100">選擇月份 ({viewDate.getFullYear()})</h3>
                <button onClick={() => setPickerMode('calendar')} className="text-xs font-black text-brand-blue uppercase tracking-widest">返回日曆</button>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {Array.from({ length: 12 }).map((_, i) => (
                  <button
                    key={`dp-month-${viewDate.getFullYear()}-${i}`}
                    onClick={() => handleMonthSelect(i)}
                    className={`py-3 rounded-xl text-sm font-bold transition-all ${viewDate.getMonth() === i ? 'bg-brand-blue text-white' : 'hover:bg-brand-blue/10 dark:text-gray-300'}`}
                  >
                    {i + 1}月
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-black text-gray-900 dark:text-gray-100">選擇年份</h3>
                <button onClick={() => setPickerMode('calendar')} className="text-xs font-black text-brand-blue uppercase tracking-widest">返回日曆</button>
              </div>
              <div className="grid grid-cols-3 gap-3 max-h-64 overflow-y-auto custom-scrollbar p-1">
                {Array.from({ length: 121 }).map((_, i) => {
                  const year = new Date().getFullYear() + 10 - i;
                  return (
                    <button
                      key={`dp-year-${year}-${i}`}
                      onClick={() => handleYearSelect(year)}
                      className={`py-3 rounded-xl text-sm font-bold transition-all ${viewDate.getFullYear() === year ? 'bg-brand-blue text-white' : 'hover:bg-brand-blue/10 dark:text-gray-300'}`}
                    >
                      {year}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
};

export interface Notification { id: string; message: string; type: 'success' | 'error' | 'info'; }

export const NotificationToast: React.FC<{ notification: Notification; onClose: (id: string) => void }> = ({ notification, onClose }) => {
  const [isExiting, setIsExiting] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => handleExit(), 5000);
    return () => clearTimeout(timer);
  }, [notification.id]);

  const handleExit = () => {
    if (isExiting) return;
    setIsExiting(true);
    setTimeout(() => onClose(notification.id), 350);
  };

  const handleCopyOnClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(notification.message).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }
  };

  const icons = { 
    success: <CheckCircle className="w-6 h-6 text-green-500 shrink-0" />, 
    error: <AlertCircle className="w-6 h-6 text-brand-pink shrink-0" />, 
    info: <Info className="w-6 h-6 text-brand-blue shrink-0" /> 
  };

  const borderColors = {
    success: 'border-green-500/40 shadow-green-500/10',
    error: 'border-red-500/40 shadow-red-500/10',
    info: 'border-brand-blue/40 shadow-brand-blue/10'
  };

  return (
    <div 
      onClick={notification.type === 'error' ? handleCopyOnClick : handleExit}
      className={`
        flex items-center space-x-4 p-5 rounded-[2.5rem] border shadow-2xl mb-4 
        bg-white/40 dark:bg-black/50 backdrop-blur-2xl cursor-pointer select-none
        transition-all duration-300 border-white/40 dark:border-white/10 glass-morphism
        pointer-events-auto
        ${borderColors[notification.type]}
        ${isExiting ? 'animate-exit-right' : 'animate-in slide-in-from-right fade-in'}
        hover:scale-[1.03] active:scale-95 group
      `}
    >
      <div className="p-2.5 rounded-2xl bg-white/70 dark:bg-dark-card/70 shadow-inner group-hover:rotate-12 transition-all">
        {icons[notification.type]}
      </div>
      <div className="flex-1">
        <p className="text-[14px] font-black text-gray-800 dark:text-gray-100 leading-tight tracking-tight">
          {notification.message}
        </p>
        <div className="flex items-center mt-1 space-x-2">
           <p className="text-[9px] font-black text-gray-400 dark:text-gray-600 uppercase tracking-widest opacity-60">
             {notification.type === 'error' ? (copied ? '✅ 已複製到剪貼簿' : '💡 點擊可複製錯誤代碼') : '按一下以立即關閉'}
           </p>
           {notification.type === 'error' && !copied && <Copy className="w-2.5 h-2.5 text-gray-400 opacity-40" />}
        </div>
      </div>
      <div 
        onClick={(e) => { e.stopPropagation(); handleExit(); }}
        className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
      >
        <X className="w-4 h-4 text-gray-400 dark:text-gray-600" />
      </div>
    </div>
  );
};

export interface ModalField {
  id: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'select' | 'date' | 'time' | 'textarea' | 'tickbox';
  placeholder?: string;
  options?: { value: string; label: string }[];
  defaultValue?: string;
  required?: boolean;
  extraFee?: number;
}

export interface ModalConfig { 
  title: string; 
  message: string; 
  inputType?: 'number' | 'text' | 'password'; 
  fields?: ModalField[];
  customContent?: React.ReactNode | ((values: Record<string, string>) => React.ReactNode);
  confirmLabel?: string; 
  onConfirm: (val?: any) => Promise<boolean | void> | void; 
  onCancel: () => void;
  hideCancel?: boolean;
}

export const CustomModal: React.FC<{ config: ModalConfig }> = ({ config }) => {
  const [inputValue, setInputValue] = useState('');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 初始化欄位值
  useEffect(() => {
    if (config.fields) {
      const initialValues: Record<string, string> = {};
      config.fields.forEach(f => {
        initialValues[f.id] = f.defaultValue || (f.type === 'tickbox' ? 'false' : '');
      });
      setFieldValues(initialValues);
    }
  }, [config.fields]);

  // 表單校驗邏輯：禁止未輸入前提交
  const isConfirmDisabled = useMemo(() => {
    if (isSubmitting) return true;
    if (config.fields) {
      return config.fields.some(f => {
        if (f.type === 'tickbox') return false; // Tickbox is always "valid" (either true or false)
        if (f.required === false) return false;
        return !fieldValues[f.id]?.trim();
      });
    }
    if (config.inputType) {
      return !inputValue.trim();
    }
    return false;
  }, [config.fields, config.inputType, fieldValues, inputValue, isSubmitting]);

  const handleConfirm = async () => {
    if (isConfirmDisabled || isSubmitting) return;
    setIsSubmitting(true);
    try {
      if (config.fields) {
        await config.onConfirm(fieldValues);
      } else {
        await config.onConfirm(inputValue);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 md:p-6 bg-black/40 backdrop-blur-md animate-in fade-in duration-300">
      <div className="bg-white/95 dark:bg-dark-card/95 backdrop-blur-2xl rounded-[2.5rem] md:rounded-[3rem] p-6 md:p-10 w-full max-w-lg shadow-2xl animate-in zoom-in duration-500 border border-white/30 dark:border-dark-border text-center max-h-[90vh] flex flex-col">
        
        <div className="shrink-0 mb-6">
          <h3 className="text-2xl font-black mb-2 text-gray-900 dark:text-gray-100 tracking-tight">{config.title}</h3>
          <p className="text-gray-500 dark:text-gray-400 font-bold text-sm leading-relaxed whitespace-pre-line">{config.message}</p>
        </div>
        
        <div className="flex-1 overflow-y-auto px-1 mb-8 custom-scrollbar">
          {config.fields ? (
            <div className="space-y-4 py-2">
              {config.fields.map((field) => (
                <div key={field.id} className="text-left space-y-1.5">
                  {field.type === 'select' ? (
                    <>
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 dark:text-gray-500 ml-1">{field.label}</label>
                      <CustomSelect
                        options={field.options || []}
                        value={fieldValues[field.id] || ''}
                        onChange={(val) => setFieldValues(prev => ({ ...prev, [field.id]: val }))}
                        placeholder={field.placeholder}
                        className="text-left"
                      />
                    </>
                  ) : field.type === 'date' ? (
                    <CustomDatePicker
                      label={field.label}
                      value={fieldValues[field.id] || ''}
                      onChange={(val) => setFieldValues(prev => ({ ...prev, [field.id]: val }))}
                    />
                  ) : field.type === 'tickbox' ? (
                    <div className="flex items-center justify-between p-4 bg-gray-50/50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl cursor-pointer hover:bg-white dark:hover:bg-dark-card transition-all shadow-sm" onClick={() => setFieldValues(prev => ({ ...prev, [field.id]: prev[field.id] === 'true' ? 'false' : 'true' }))}>
                      <div className="flex items-center space-x-3">
                        <div className={`w-6 h-6 rounded-lg border-2 flex items-center justify-center transition-all ${fieldValues[field.id] === 'true' ? 'bg-brand-blue border-brand-blue' : 'border-gray-300 dark:border-gray-600'}`}>
                          {fieldValues[field.id] === 'true' && <CheckCircle className="w-4 h-4 text-white" />}
                        </div>
                        <span className="text-sm font-bold text-gray-700 dark:text-gray-300">{field.label}</span>
                      </div>
                      {field.extraFee && field.extraFee > 0 && (
                        <span className="text-[10px] font-black text-brand-pink bg-brand-pink/10 px-2 py-1 rounded-lg">+$ {field.extraFee}</span>
                      )}
                    </div>
                  ) : field.type === 'textarea' ? (
                    <>
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 dark:text-gray-500 ml-1">{field.label}</label>
                      <textarea
                        disabled={isSubmitting}
                        rows={5}
                        className="w-full px-5 py-3.5 bg-gray-50/50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue font-bold text-base dark:text-gray-100 shadow-sm disabled:opacity-50 resize-none"
                        placeholder={field.placeholder || "..."}
                        value={fieldValues[field.id] || ''}
                        onChange={(e) => setFieldValues(prev => ({ ...prev, [field.id]: e.target.value }))}
                      />
                    </>
                  ) : (
                    <>
                      <label className="text-[10px] font-black uppercase tracking-widest text-gray-400 dark:text-gray-500 ml-1">{field.label}</label>
                      <input
                        type={field.type}
                        disabled={isSubmitting}
                        className="w-full px-5 py-3.5 bg-gray-50/50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-2xl outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue font-bold text-base dark:text-gray-100 shadow-sm disabled:opacity-50"
                        placeholder={field.placeholder || "..."}
                        value={fieldValues[field.id] || ''}
                        onChange={(e) => setFieldValues(prev => ({ ...prev, [field.id]: e.target.value }))}
                      />
                    </>
                  )}
                </div>
              ))}
            </div>
          ) : config.inputType && (
            <div className="py-2">
              <input
                autoFocus
                disabled={isSubmitting}
                type={config.inputType}
                className="w-full p-6 bg-gray-50/50 dark:bg-dark-bg/50 border-2 border-gray-100 dark:border-dark-border rounded-3xl outline-none focus:ring-4 focus:ring-brand-blue/10 focus:border-brand-blue font-black text-2xl dark:text-gray-100 text-center shadow-inner disabled:opacity-50"
                placeholder="..."
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleConfirm()}
              />
            </div>
          )}
        </div>

        {config.customContent && (
          <div className="shrink-0 mb-6">
            {typeof config.customContent === 'function' 
              ? config.customContent(fieldValues) 
              : config.customContent}
          </div>
        )}
        
        <div className="shrink-0 flex space-x-4">
          {!config.hideCancel && !isSubmitting && (
            <button onClick={config.onCancel} className="flex-1 py-4 text-gray-400 font-black hover:bg-gray-100 dark:hover:bg-dark-bg rounded-2xl transition-all text-sm uppercase tracking-widest">取消</button>
          )}
          <button 
            onClick={handleConfirm} 
            disabled={isConfirmDisabled}
            className={`
              flex-1 py-4 font-black rounded-2xl shadow-xl transition-all text-sm uppercase tracking-widest flex items-center justify-center space-x-2
              ${isConfirmDisabled 
                ? 'bg-gray-200 dark:bg-gray-800 text-gray-400 opacity-30 cursor-not-allowed scale-100' 
                : 'bg-gray-900 dark:bg-gray-100 dark:text-gray-900 text-white hover-lift active:scale-95'
              }
            `}
          >
            {isSubmitting && <RefreshCw className="w-4 h-4 animate-spin" />}
            <span>{isSubmitting ? "處理中..." : (config.confirmLabel || "確認")}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
