import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X } from 'lucide-react';
import { Student, ClassRecord, PurchaseRecord } from '../types';
import ViewRecordModal from '../components/ViewRecordModal';
import SigningModal from '../components/SigningModal';
import CustomTimePicker from '../components/CustomTimePicker';
import CustomDatePicker from '../components/CustomDatePicker';
import { collection, getDocsFromServer, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { getRecordDisplayStatus, getStatusLabel, getStatusColorClass, formatDateWithWeekday, formatDateTimeWithWeekday, getStudentBookingQuota, formatStudentQuotaLabel, isPendingLesson, calculateEndTime, findScheduleConflict } from '../utils/recordUtils';

interface StudentsProps {
  students: Student[];
  records: ClassRecord[];
  purchaseRecords?: PurchaseRecord[];
  isAddingStudent?: boolean;
  onAddModalClose?: () => void;
  onAddStudent: (student: Omit<Student, 'id' | 'joinDate'>) => void;
  onScheduleClass: (record: Omit<ClassRecord, 'id' | 'createdAt' | 'status'>) => Promise<void>;
  onRenewClasses: (studentId: string, additionalClasses: number) => void;
  onRenewOnlineClasses: (studentId: string, duration: 'quarter' | 'half' | 'year', startDate: string, endDate: string) => void;
  onDeleteStudent: (studentId: string) => void;
  onUpdateRecord: (id: string, date: string, time: string) => void;
  onUpdateStudentName?: (id: string, newName: string) => void;
  onSignRecord: (id: string, coachSig: string, studentSig: string) => void;
}

export default function Students({ students, records, purchaseRecords = [], isAddingStudent, onAddModalClose, onAddStudent, onScheduleClass, onRenewClasses, onRenewOnlineClasses, onDeleteStudent, onUpdateRecord, onUpdateStudentName, onSignRecord }: StudentsProps) {
  const [search, setSearch] = useState('');
  const [courseTypeTab, setCourseTypeTab] = useState<'physical' | 'online'>('physical');
  const [showAddModal, setShowAddModal] = useState(false);

  useEffect(() => {
    if (isAddingStudent) {
      setShowAddModal(true);
      onAddModalClose?.();
    }
  }, [isAddingStudent, onAddModalClose]);
  const [schedulingStudent, setSchedulingStudent] = useState<Student | null>(null);
  const [scheduleError, setScheduleError] = useState('');
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const scheduleInFlight = useRef(false);
  const [renewingStudent, setRenewingStudent] = useState<Student | null>(null);
  const [viewingStudent, setViewingStudent] = useState<Student | null>(null);
  const [signingRecord, setSigningRecord] = useState<ClassRecord | null>(null);
  const [viewingRecordId, setViewingRecordId] = useState<string | null>(null);
  const [recordTab, setRecordTab] = useState<'scheduled' | 'completed' | 'purchases'>('scheduled');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  
  const [isEditingStudent, setIsEditingStudent] = useState(false);
  const [editStudentName, setEditStudentName] = useState('');

  const handleUpdateStudentName = () => {
    if (viewingStudent && editStudentName.trim() && onUpdateStudentName) {
      onUpdateStudentName(viewingStudent.id, editStudentName.trim());
      setViewingStudent({ ...viewingStudent, name: editStudentName.trim() });
    }
    setIsEditingStudent(false);
  };

  const [newStudent, setNewStudent] = useState<{
    name: string;
    remainingClasses: number;
    totalClasses: number;
    courseType: 'online' | 'physical';
    onlineDuration: 'quarter' | 'half' | 'year';
    startDate: string;
    endDate: string;
  }>({
    name: '',
    remainingClasses: 12,
    totalClasses: 12,
    courseType: 'physical',
    onlineDuration: 'quarter',
    startDate: new Date().toISOString().split('T')[0],
    endDate: ''
  });

  const calculateEndDate = (startDateStr: string, duration: 'quarter' | 'half' | 'year') => {
    if (!startDateStr) return '';
    const start = new Date(startDateStr);
    let weeks = 13;
    if (duration === 'half') weeks = 26;
    if (duration === 'year') weeks = 52;
    
    const end = new Date(start.getTime());
    end.setDate(start.getDate() + (weeks * 7) - 1);
    
    return `${end.getFullYear()}-${(end.getMonth() + 1).toString().padStart(2, '0')}-${end.getDate().toString().padStart(2, '0')}`;
  };

  useEffect(() => {
    if (newStudent.courseType === 'online') {
      const calculatedEnd = calculateEndDate(newStudent.startDate, newStudent.onlineDuration);
      if (calculatedEnd !== newStudent.endDate) {
        setNewStudent(prev => ({ ...prev, endDate: calculatedEnd }));
      }
    }
  }, [newStudent.startDate, newStudent.onlineDuration, newStudent.courseType]);

  const [scheduleData, setScheduleData] = useState(() => {
    const now = new Date();
    const defaultDate = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
    // Default time: closest 30-min interval (round down)
    let h = now.getHours();
    let m = now.getMinutes();
    
    if (m >= 30) {
      m = 30;
    } else {
      m = 0;
    }
    
    if (h < 9) { h = 9; m = 0; }
    else if (h >= 21) { h = 21; m = 0; }
    
    const defaultTime = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
    return {
      date: defaultDate,
      time: defaultTime
    };
  });

  const getValidFutureTime = (dateStr: string, currentTime: string) => {
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
    const isToday = dateStr === todayStr;
    if (!isToday) return currentTime;
    
    const currentTotalMinutes = now.getHours() * 60 + now.getMinutes();
    const minAllowedTotalMinutes = currentTotalMinutes - 90;
    
    const [h, m] = currentTime.split(':').map(Number);
    const selectedTotalMinutes = h * 60 + m;
    
    if (selectedTotalMinutes < minAllowedTotalMinutes) {
      let nh = now.getHours();
      let nm = now.getMinutes();
      
      if (nm >= 30) {
        nm = 30;
      } else {
        nm = 0;
      }
      
      if (nh < 9) { nh = 9; nm = 0; }
      else if (nh >= 21) { nh = 21; nm = 0; }
      
      return `${nh.toString().padStart(2, '0')}:${nm.toString().padStart(2, '0')}`;
    }
    
    return currentTime;
  };

  useEffect(() => {
    if (schedulingStudent) {
      const now = new Date();
      const dateStr = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
      let h = now.getHours();
      let m = now.getMinutes();
      
      if (m >= 30) {
        m = 30;
      } else {
        m = 0;
      }
      
      if (h < 9) { h = 9; m = 0; }
      else if (h >= 21) { h = 21; m = 0; }
      
      const defaultTime = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
      
      setScheduleData({
        date: dateStr,
        time: defaultTime
      });
    }
  }, [schedulingStudent]);

  useEffect(() => {
    const validTime = getValidFutureTime(scheduleData.date, scheduleData.time);
    if (validTime !== scheduleData.time) {
      setScheduleData(prev => ({ ...prev, time: validTime }));
    }
  }, [scheduleData.date]);

  const [showInlineDatePicker, setShowInlineDatePicker] = useState(false);
  const [datePickerTarget, setDatePickerTarget] = useState<'schedule' | 'start' | 'end'>('schedule');
  const [showInlineTimePicker, setShowInlineTimePicker] = useState(false);
  const [viewDate, setViewDate] = useState(new Date());
  
  const hourScrollRef = useRef<HTMLDivElement>(null);
  const minuteScrollRef = useRef<HTMLDivElement>(null);

  const daysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
  const firstDayOfMonth = (year: number, month: number) => new Date(year, month, 1).getDay();
  const monthNames = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
  const weekDays = ["日", "一", "二", "三", "四", "五", "六"];

  const hours = Array.from({ length: 24 }, (_, i) => i.toString().padStart(2, '0'));
  const minutes = Array.from({ length: 12 }, (_, i) => (i * 5).toString().padStart(2, '0'));

  const [renewAmount, setRenewAmount] = useState(10);
  const [renewOnlineDuration, setRenewOnlineDuration] = useState<'quarter' | 'half' | 'year'>('quarter');
  const [renewStartDate, setRenewStartDate] = useState('');
  const [renewEndDate, setRenewEndDate] = useState('');

  useEffect(() => {
    if (renewingStudent?.courseType === 'online') {
      let nextStartDate = new Date();
      if (renewingStudent.endDate) {
        const currentEnd = new Date(renewingStudent.endDate);
        nextStartDate = new Date(currentEnd.getTime() + 24 * 60 * 60 * 1000);
      }
      const startDateStr = `${nextStartDate.getFullYear()}-${(nextStartDate.getMonth() + 1).toString().padStart(2, '0')}-${nextStartDate.getDate().toString().padStart(2, '0')}`;
      setRenewStartDate(startDateStr);
      setRenewEndDate(calculateEndDate(startDateStr, renewOnlineDuration));
    }
  }, [renewingStudent]);

  useEffect(() => {
    if (renewingStudent?.courseType === 'online') {
      setRenewEndDate(calculateEndDate(renewStartDate, renewOnlineDuration));
    }
  }, [renewStartDate, renewOnlineDuration]);

  const viewingRecord = records.find(r => r.id === viewingRecordId);

  const filteredStudents = students.filter(s => 
    s.name.includes(search) && (s.courseType === courseTypeTab || (!s.courseType && courseTypeTab === 'physical'))
  ).sort((a, b) => {
    const aIsEmpty = a.courseType === 'online' ? (new Date(a.endDate || '') < new Date()) : ((a.remainingClasses || 0) <= 0);
    const bIsEmpty = b.courseType === 'online' ? (new Date(b.endDate || '') < new Date()) : ((b.remainingClasses || 0) <= 0);
    
    if (aIsEmpty && !bIsEmpty) return 1;
    if (!aIsEmpty && bIsEmpty) return -1;
    return 0;
  });

  useEffect(() => {
    if (showInlineTimePicker) {
      const [h, m] = scheduleData.time.split(':');
      
      // Small delay to ensure the modal is fully rendered before scrolling
      setTimeout(() => {
        if (hourScrollRef.current) {
          const hourIndex = hours.indexOf(h);
          if (hourIndex !== -1) {
            hourScrollRef.current.scrollTo({
              top: hourIndex * 48,
              behavior: 'auto'
            });
          }
        }
        if (minuteScrollRef.current) {
          const minuteIndex = minutes.indexOf(m);
          if (minuteIndex !== -1) {
            minuteScrollRef.current.scrollTo({
              top: minuteIndex * 48,
              behavior: 'auto'
            });
          }
        }
      }, 100);
    }
  }, [showInlineTimePicker]);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    
    if (!newStudent.name.trim()) {
      setFormError('請填寫學員姓名');
      return;
    }
    
    const studentData = { ...newStudent };
    if (studentData.courseType === 'online') {
      studentData.totalClasses = 0;
      studentData.remainingClasses = 0;
    }
    
    onAddStudent(studentData);
    setShowAddModal(false);
    setNewStudent({ 
      name: '', 
      remainingClasses: 12, 
      totalClasses: 12,
      courseType: 'physical',
      onlineDuration: 'quarter',
      startDate: new Date().toISOString().split('T')[0],
      endDate: ''
    });
  };

  const handleSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedulingStudent || scheduleInFlight.current) return;
    setScheduleError('');

    if (schedulingStudent.courseType !== 'online') {
      const quota = getStudentBookingQuota(schedulingStudent, records);
      if (quota.availableToBook <= 0) {
        alert('⚠️ 該學員可排課堂數已為 0 ！該續課啦！');
        return;
      }
    }

    scheduleInFlight.current = true;
    setScheduleSaving(true);
    try {
      const date = scheduleData.date.replace(/\//g, '-');
      const time = scheduleData.time;
      const endTime = calculateEndTime(time);
      const recordsRef = collection(db, 'records');
      const existing = await getDocsFromServer(query(recordsRef, where('date', 'in', [date, date.replace(/-/g, '/')])));
      const conflict = findScheduleConflict(existing.docs.map(record => record.data()), time, endTime);
      if (conflict) {
        setScheduleError(conflict);
        return;
      }

      await onScheduleClass({ studentId: schedulingStudent.id, studentName: schedulingStudent.name, date, time, endTime });
      setSchedulingStudent(null);
    } catch (error) {
      console.error('Student booking failed:', error);
      setScheduleError('無法完成預約，請確認網路連線後再試。');
    } finally {
      scheduleInFlight.current = false;
      setScheduleSaving(false);
    }
  };

  const handleRenew = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    
    if (!renewingStudent) return;
    
    if (renewingStudent.courseType === 'online') {
      onRenewOnlineClasses(renewingStudent.id, renewOnlineDuration, renewStartDate, renewEndDate);
    } else {
      if (renewAmount <= 0) {
        setFormError('請輸入有效的堂數');
        return;
      }
      onRenewClasses(renewingStudent.id, renewAmount);
    }
    
    setRenewingStudent(null);
    setRenewAmount(10);
  };

  const handleDelete = () => {
    if (viewingStudent) {
      onDeleteStudent(viewingStudent.id);
      setViewingStudent(null);
      setShowDeleteConfirm(false);
    }
  };

  const getStudentRecords = (studentName: string) => {
    return records
      .filter(r => r.studentName === studentName && r.type !== 'custom')
      .sort((a, b) => {
        const dateA = new Date(`${a.date}T${a.time}`);
        const dateB = new Date(`${b.date}T${b.time}`);
        return dateB.getTime() - dateA.getTime();
      });
  };

  return (
    <div className="h-full flex flex-col relative">
      <div className="p-5 pb-2 bg-white/50 backdrop-blur-md sticky top-0 z-10 border-b border-slate-200/50">
        <div className="flex justify-between items-center mb-4 pt-4">
          <h1 className="text-2xl font-bold text-slate-900">學員管理</h1>
          <button 
            onClick={() => setShowAddModal(true)}
            className="px-4 py-2 bg-white text-cyan-600 border border-cyan-100 rounded-xl flex items-center justify-center shadow-sm active:scale-95 transition-transform text-sm font-bold"
          >
            新增學員 +
          </button>
        </div>
        
        <div className="relative mb-4">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">🔍</span>
          <input 
            type="text"
            placeholder="搜尋姓名..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-white/80 border border-slate-200/60 rounded-xl py-2.5 pl-10 pr-4 text-sm text-slate-900 placeholder-slate-400 focus:bg-white focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 transition-all outline-none shadow-sm"
          />
        </div>

        <div className="flex bg-slate-100 p-1 rounded-xl mb-2">
          <button
            onClick={() => setCourseTypeTab('physical')}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
              courseTypeTab === 'physical' ? 'bg-white text-cyan-600 shadow-sm' : 'text-slate-500'
            }`}
          >
            實體
          </button>
          <button
            onClick={() => setCourseTypeTab('online')}
            className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
              courseTypeTab === 'online' ? 'bg-white text-cyan-600 shadow-sm' : 'text-slate-500'
            }`}
          >
            線上
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-3">
        {filteredStudents.map((student) => {
          const isEmpty = student.courseType === 'online' ? (new Date(student.endDate || '') < new Date()) : ((student.remainingClasses || 0) <= 0);

          return (
          <motion.div 
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            key={student.id} 
            onClick={() => setViewingStudent(student)}
            className={`bg-white/80 backdrop-blur-md p-4 rounded-2xl shadow-[0_0_15px_rgba(6,182,212,0.05)] border border-cyan-100/50 flex items-center justify-between cursor-pointer active:scale-95 transition-all group relative overflow-hidden ${isEmpty ? 'empty-classes opacity-60 !bg-slate-100 grayscale-[0.2] border-slate-200' : 'hover:bg-white hover:shadow-[0_0_25px_rgba(6,182,212,0.2)] hover:border-cyan-200'}`}
          >
            <div className="absolute inset-0 bg-gradient-to-r from-cyan-500/0 to-cyan-500/0 group-hover:from-cyan-500/5 group-hover:to-transparent transition-all duration-500" />
            <div className="relative z-10 flex items-center space-x-4">
              <div className={`w-12 h-12 flex items-center justify-center font-bold text-lg rounded-full border transition-all ${isEmpty ? 'bg-slate-200 text-slate-500 border-slate-300' : 'bg-cyan-50 text-cyan-600 border-cyan-100 group-hover:bg-cyan-100 group-hover:shadow-[0_0_15px_rgba(6,182,212,0.3)]'}`}>
                {student.name.charAt(0)}
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <h3 className={`font-semibold ${isEmpty ? 'text-slate-600' : 'text-slate-900'}`}>{student.name}</h3>
                </div>
              </div>
            </div>
            <div className="relative z-10 flex flex-col items-end space-y-2">
              <div className="text-right">
                {student.courseType === 'online' ? (
                  <>
                    <div className={`text-sm font-bold ${isEmpty ? 'text-slate-500' : 'text-cyan-600'}`}>{student.endDate?.replace(/-/g, '/')}</div>
                    <div className="text-[10px] text-slate-400">結束日期</div>
                  </>
                ) : (
                  <>
                    {(() => {
                      const { rawRemaining, pendingLessonsCount } = getStudentBookingQuota(student, records);
                      const unsignedCount = records.filter(record =>
                        isPendingLesson(record, student) && getRecordDisplayStatus(record) === 'late_pending'
                      ).length;
                      const scheduledCount = pendingLessonsCount - unsignedCount;
                      return (
                        <>
                          <div className={`text-xl font-bold ${rawRemaining <= 0 ? 'text-amber-500' : 'text-cyan-600'}`}>
                            {rawRemaining}
                          </div>
                          {pendingLessonsCount > 0 && (
                            <div className="mt-0.5 flex flex-wrap justify-end gap-1 text-[10px] font-medium tabular-nums">
                              {scheduledCount > 0 && (
                                <span className="whitespace-nowrap rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">
                                  已排課 {scheduledCount} 堂
                                </span>
                              )}
                              {unsignedCount > 0 && (
                                <span className="whitespace-nowrap rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">
                                  未簽課 {unsignedCount} 堂
                                </span>
                              )}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </>
                )}
              </div>
              <div className="flex space-x-2">
                <button 
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenewingStudent(student);
                  }}
                  className={`flex items-center space-x-1 px-3 py-1.5 border rounded-lg text-xs font-bold active:scale-95 transition-transform ${isEmpty ? 'bg-orange-50 text-orange-600 border-orange-200 hover:bg-orange-100 shadow-[0_0_10px_rgba(249,115,22,0.2)]' : 'bg-emerald-50 text-emerald-600 border-emerald-100 hover:bg-emerald-100'}`}
                >
                  <span>🔄 續課</span>
                </button>
                {student.courseType !== 'online' && !isEmpty && (
                  <button 
                    onClick={(e) => {
                      e.stopPropagation();
                      setScheduleError('');
                      setSchedulingStudent(student);
                    }}
                    className="flex items-center space-x-1 px-3 py-1.5 bg-blue-50 text-blue-600 border border-blue-100 rounded-lg text-xs font-bold active:scale-95 transition-transform hover:bg-blue-100"
                  >
                    <span>📅 排課</span>
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        );
        })}

        {filteredStudents.length === 0 && (
          <div className="text-center py-10 text-slate-400">
            <div className="text-5xl mb-3 opacity-50">👥</div>
            <p>找不到學員</p>
          </div>
        )}
      </div>

      {/* Student Detail Modal */}
      {viewingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 pb-24 sm:p-6 sm:pb-24">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white/95 backdrop-blur-xl w-full max-w-lg rounded-[2.5rem] overflow-hidden flex flex-col max-h-[70vh] relative no-scrollbar shadow-[0_0_60px_rgba(0,0,0,0.2)]"
          >
            {/* Ambient Background Glows inside modal */}
            <div className="absolute top-0 left-0 w-full h-full overflow-hidden pointer-events-none z-0">
              <div className="absolute top-[-10%] left-[-10%] w-[60%] h-[40%] rounded-full bg-cyan-400/20 blur-[80px]" />
              <div className="absolute bottom-[-10%] right-[-10%] w-[60%] h-[40%] rounded-full bg-blue-400/10 blur-[80px]" />
            </div>

            <div className="bg-white/50 backdrop-blur-md sticky top-0 z-20 border-b border-slate-200/50">
              <div className="p-5 sm:p-6 pb-4 flex justify-between items-center">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 bg-cyan-50 text-cyan-600 border border-cyan-100 rounded-full flex items-center justify-center font-bold">
                    {viewingStudent.name.charAt(0)}
                  </div>
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-slate-900">{viewingStudent.name}</h2>
                    <div className="flex items-center space-x-2">
                      <p className="text-xs sm:text-sm text-slate-500">
                        {viewingStudent.courseType === 'online' ? '線上課程' : formatStudentQuotaLabel(viewingStudent, records)}
                      </p>
                      {viewingStudent.courseType === 'online' && viewingStudent.endDate && (
                        <span className="text-[10px] text-slate-400">至 {viewingStudent.endDate.replace(/-/g, '/')}</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center space-x-1 sm:space-x-2">
                  <button 
                    onClick={() => {
                      setEditStudentName(viewingStudent.name);
                      setIsEditingStudent(true);
                    }}
                    className="p-2 bg-slate-100 rounded-full text-slate-500 hover:text-cyan-600 transition-colors"
                  >
                    ✏️
                  </button>
                  <button onClick={() => {
                    setViewingStudent(null);
                    setRecordTab('scheduled');
                  }} className="p-2 bg-slate-100 rounded-full text-slate-500 hover:text-slate-900 transition-colors">
                    ❌
                  </button>
                </div>
              </div>
              <div className="px-5 sm:px-6 pb-4">
                {viewingStudent.courseType !== 'online' ? (
                  <div className="flex bg-slate-100 p-1 rounded-xl">
                    <button
                      onClick={() => setRecordTab('scheduled')}
                      className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                        recordTab === 'scheduled' ? 'bg-white text-cyan-600 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      已約課
                    </button>
                    <button
                      onClick={() => setRecordTab('completed')}
                      className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                        recordTab === 'completed' ? 'bg-white text-emerald-600 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      已完成
                    </button>
                    <button
                      onClick={() => setRecordTab('purchases')}
                      className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                        recordTab === 'purchases' ? 'bg-white text-indigo-600 shadow-sm' : 'text-slate-500'
                      }`}
                    >
                      購課紀錄
                    </button>
                  </div>
                ) : (
                  <div className="flex bg-slate-100 p-1 rounded-xl">
                    <button
                      className="flex-1 py-2 text-xs font-bold rounded-lg transition-all bg-white text-indigo-600 shadow-sm"
                    >
                      購課紀錄
                    </button>
                  </div>
                )}
              </div>
            </div>
            
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-50/50 relative z-10">
              <div className="space-y-3">
                {(() => {
                  if (viewingStudent.courseType === 'online' || recordTab === 'purchases') {
                    const studentPurchases = purchaseRecords.filter(p => p.studentId === viewingStudent.id);
                    
                    if (studentPurchases.length === 0) {
                      return (
                        <div className="text-center py-8 sm:py-10 text-slate-400">
                          <div className="text-4xl sm:text-5xl mb-3 opacity-50">💰</div>
                          <p className="text-sm sm:text-base">尚無購課紀錄</p>
                        </div>
                      );
                    }
                    
                    return studentPurchases.map((purchase) => (
                      <div 
                        key={purchase.id} 
                        className="bg-white/80 backdrop-blur-sm p-4 rounded-2xl shadow-[0_0_15px_rgba(99,102,241,0.05)] border border-indigo-100/50 relative overflow-hidden"
                      >
                        <div className="relative z-10 flex justify-between items-start mb-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900">{purchase.type === 'initial' ? '首次購課' : '續課'}</div>
                            <div className="text-xs text-slate-500">{purchase.purchaseDate}</div>
                          </div>
                          <div className="flex flex-col items-end space-y-2">
                            {purchase.onlineDuration ? (
                              <div className={`px-2 py-1 text-[10px] font-bold rounded-md uppercase tracking-wider border ${purchase.type === 'initial' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' : 'bg-purple-50 text-purple-600 border-purple-100'}`}>
                                {purchase.onlineDuration === 'quarter' ? '一季' : purchase.onlineDuration === 'half' ? '半年' : '一年'}
                              </div>
                            ) : viewingStudent.courseType === 'online' ? (
                              <div className={`px-2 py-1 text-[10px] font-bold rounded-md uppercase tracking-wider border ${purchase.type === 'initial' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' : 'bg-purple-50 text-purple-600 border-purple-100'}`}>
                                {viewingStudent.onlineDuration === 'quarter' ? '一季' : viewingStudent.onlineDuration === 'half' ? '半年' : viewingStudent.onlineDuration === 'year' ? '一年' : '線上課程'}
                              </div>
                            ) : (
                              <div className={`px-2 py-1 text-[10px] font-bold rounded-md uppercase tracking-wider border ${purchase.type === 'initial' ? 'bg-indigo-50 text-indigo-600 border-indigo-100' : 'bg-purple-50 text-purple-600 border-purple-100'}`}>
                                {purchase.type === 'renewal'
                                  ? `+${purchase.purchasedAmount} 堂`
                                  : purchase.initialRemainingClasses != null
                                    ? `起始 ${purchase.initialRemainingClasses} 堂`
                                    : `方案 ${purchase.purchasedAmount} 堂`}
                              </div>
                            )}
                            {purchase.type === 'renewal' && !purchase.onlineDuration && viewingStudent.courseType !== 'online' && (
                              <div className="text-[10px] text-slate-400">
                                續課前總堂數: {purchase.previousTotal}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ));
                  }

                  const studentRecords = getStudentRecords(viewingStudent.name);
                  const filteredRecords = studentRecords.filter(r => 
                    recordTab === 'completed' ? getRecordDisplayStatus(r) === 'completed' : getRecordDisplayStatus(r) !== 'completed'
                  ).sort((a, b) => {
                    const timeA = new Date(`${a.date}T${a.time}`).getTime();
                    const timeB = new Date(`${b.date}T${b.time}`).getTime();
                    return recordTab === 'completed' ? timeB - timeA : timeA - timeB;
                  });
                  
                  if (filteredRecords.length === 0) {
                    return (
                      <div className="text-center py-8 sm:py-10 text-slate-400">
                        <div className="text-4xl sm:text-5xl mb-3 opacity-50">📅</div>
                        <p className="text-sm sm:text-base">{recordTab === 'completed' ? '尚無已完成課程' : '目前無預約課程'}</p>
                      </div>
                    );
                  }
                  
                  return filteredRecords.map((record) => {
                    const displayStatus = getRecordDisplayStatus(record);
                    return (
                      <div 
                        key={record.id} 
                        onClick={() => displayStatus !== 'completed' ? setSigningRecord(record) : setViewingRecordId(record.id)}
                        className="bg-white/80 backdrop-blur-sm p-4 rounded-2xl shadow-[0_0_15px_rgba(6,182,212,0.05)] border border-cyan-100/50 cursor-pointer active:scale-95 transition-all hover:shadow-[0_0_20px_rgba(6,182,212,0.2)] hover:border-cyan-300 group relative overflow-hidden"
                      >
                        <div className="absolute inset-0 bg-gradient-to-br from-cyan-500/0 to-cyan-500/0 group-hover:from-cyan-500/5 group-hover:to-transparent transition-all duration-300" />
                        <div className="relative z-10 flex justify-between items-start mb-2">
                          <div>
                            <div className="text-sm font-bold text-slate-900 group-hover:text-cyan-700 transition-colors">{record.time}</div>
                            <div className="text-xs text-slate-500">{formatDateWithWeekday(record.date)}</div>
                          </div>
                          <div className="flex flex-col items-end space-y-2">
                            <div className={`px-2 py-1 text-[10px] font-bold rounded-md uppercase tracking-wider border ${getStatusColorClass(displayStatus)}`}>
                              {getStatusLabel(displayStatus)}
                            </div>
                          </div>
                        </div>
                        
                        {displayStatus === 'completed' && record.signedAt && (
                          <div className="relative z-10 mt-3 pt-3 border-t border-slate-100 text-xs text-slate-400 flex justify-between items-center">
                            <span>簽名時間：</span>
                            <span className="font-medium text-slate-600">{formatDateTimeWithWeekday(record.signedAt)}</span>
                          </div>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          </motion.div>
        </div>
      )}

      {/* Edit Student Modal (Includes Delete) */}
      {isEditingStudent && viewingStudent && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 pb-24 sm:p-6 sm:pb-24">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white rounded-[2.5rem] p-6 sm:p-8 w-full max-w-[320px] shadow-2xl text-center no-scrollbar"
          >
            <h3 className="text-lg font-bold text-slate-900 mb-6">編輯學員</h3>
            <div className="mb-6">
              <label className="block text-sm font-medium text-slate-700 mb-1 text-left">姓名</label>
              <input 
                type="text" 
                value={editStudentName}
                onChange={e => setEditStudentName(e.target.value)}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-slate-900 focus:bg-white focus:border-cyan-500 outline-none transition-all"
              />
            </div>
            <div className="space-y-3">
              <button 
                onClick={handleUpdateStudentName}
                className="w-full py-3 bg-cyan-500 text-white font-bold rounded-xl shadow-lg shadow-cyan-500/30 active:scale-95 transition-all"
              >
                儲存變更
              </button>
              <button 
                onClick={() => {
                  setIsEditingStudent(false);
                  setShowDeleteConfirm(true);
                }}
                className="w-full py-3 bg-red-50 text-red-500 border border-red-100 rounded-xl font-bold active:scale-95 transition-all hover:bg-red-100"
              >
                刪除學員
              </button>
              <button 
                onClick={() => setIsEditingStudent(false)}
                className="w-full py-3 bg-slate-100 text-slate-600 font-bold rounded-xl active:scale-95 transition-all"
              >
                取消
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 pb-24 sm:p-6 sm:pb-24">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white rounded-[2.5rem] p-6 sm:p-8 w-full max-w-[320px] shadow-2xl text-center no-scrollbar"
          >
            <div className="w-16 h-16 bg-red-50 text-red-500 rounded-full flex items-center justify-center text-2xl mx-auto mb-4 border border-red-100">
              ⚠️
            </div>
            <h3 className="text-lg font-bold text-slate-900 mb-2">確認刪除學員？</h3>
            <p className="text-sm text-slate-500 mb-6">
              您即將刪除 <span className="font-bold text-slate-900">{viewingStudent?.name}</span> 的所有資料，此操作不可撤銷。
            </p>
            <div className="space-y-2">
              <button 
                onClick={handleDelete}
                className="w-full py-3 bg-red-500 text-white font-bold rounded-xl shadow-lg shadow-red-500/30 active:scale-95 transition-all"
              >
                確認刪除
              </button>
              <button 
                onClick={() => setShowDeleteConfirm(false)}
                className="w-full py-3 bg-slate-100 text-slate-600 font-bold rounded-xl active:scale-95 transition-all"
              >
                取消
              </button>
            </div>
          </motion.div>
        </div>
      )}

      {/* Add Student Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 pb-24 sm:p-6 sm:pb-24">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white/95 backdrop-blur-xl w-full max-w-md rounded-[2.5rem] p-6 sm:p-8 shadow-[0_0_60px_rgba(0,0,0,0.2)]"
          >
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-bold text-slate-900">新增學員</h2>
              <button onClick={() => setShowAddModal(false)} className="p-2 bg-slate-100 rounded-full text-slate-500 hover:text-slate-900 transition-colors">
                ❌
              </button>
            </div>
            
            <form onSubmit={handleAdd} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">姓名</label>
                <div className="relative">
                  <input 
                    type="text" 
                    value={newStudent.name}
                    onChange={e => {
                      setNewStudent({...newStudent, name: e.target.value});
                      if (formError) setFormError(null);
                    }}
                    className={`w-full bg-white/80 border ${formError ? 'border-red-400 focus:ring-red-500' : 'border-slate-200/60 focus:border-cyan-500 focus:ring-cyan-500'} rounded-xl px-4 py-3 text-slate-900 placeholder-slate-400 focus:bg-white focus:ring-1 outline-none transition-all shadow-sm`}
                    placeholder="例如：王小明"
                  />
                  {formError && (
                    <motion.div 
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="absolute left-0 right-0 top-full mt-1 z-20"
                    >
                      <div className="bg-red-500 text-white text-[10px] px-3 py-1.5 rounded-lg shadow-lg flex items-center space-x-1.5 w-fit">
                        <span>⚠️</span>
                        <span>{formError}</span>
                      </div>
                    </motion.div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-sm font-medium text-slate-700">購買類型</label>
                <div className="flex bg-slate-100 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setNewStudent({...newStudent, courseType: 'physical'})}
                    className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                      newStudent.courseType === 'physical' ? 'bg-white text-cyan-600 shadow-sm' : 'text-slate-500'
                    }`}
                  >
                    實體
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewStudent({...newStudent, courseType: 'online'})}
                    className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                      newStudent.courseType === 'online' ? 'bg-white text-cyan-600 shadow-sm' : 'text-slate-500'
                    }`}
                  >
                    線上
                  </button>
                </div>
              </div>

              {newStudent.courseType === 'physical' ? (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-slate-700">購買堂數</label>
                    <div className="grid grid-cols-2 gap-3">
                      {[
                        { label: '體驗/單堂', classes: 1 },
                        { label: '12 堂', classes: 12 },
                        { label: '24 堂', classes: 24 },
                        { label: '36 堂', classes: 36 }
                      ].map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => setNewStudent({...newStudent, totalClasses: item.classes, remainingClasses: item.classes})}
                          className={`py-3 rounded-xl font-bold text-sm transition-all ${
                            newStudent.totalClasses === item.classes
                              ? 'bg-cyan-500 text-white shadow-lg shadow-cyan-500/30'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">剩餘堂數 (可手動調整)</label>
                    <input 
                      type="number" 
                      value={newStudent.remainingClasses}
                      onChange={e => setNewStudent({...newStudent, remainingClasses: parseInt(e.target.value) || 0})}
                      className="w-full bg-white/80 border border-slate-200/60 rounded-xl px-4 py-3 text-slate-900 focus:bg-white focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500 outline-none transition-all shadow-sm"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <label className="block text-sm font-medium text-slate-700">課程時間</label>
                    <div className="grid grid-cols-3 gap-3">
                      {[
                        { id: 'quarter', label: '一季' },
                        { id: 'half', label: '半年' },
                        { id: 'year', label: '一年' }
                      ].map((dur) => (
                        <button
                          key={dur.id}
                          type="button"
                          onClick={() => setNewStudent({...newStudent, onlineDuration: dur.id as any})}
                          className={`py-3 rounded-xl font-bold text-sm transition-all ${
                            newStudent.onlineDuration === dur.id
                              ? 'bg-cyan-500 text-white shadow-lg shadow-cyan-500/30'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {dur.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">開始時間</label>
                      <button 
                        type="button"
                        onClick={() => {
                          setDatePickerTarget('start');
                          setShowInlineDatePicker(true);
                        }}
                        className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-slate-900 flex items-center justify-between text-left shadow-sm hover:border-cyan-500 transition-colors"
                      >
                        <span className="font-medium text-slate-700">{newStudent.startDate.replace(/-/g, '/')}</span>
                        <span className="text-cyan-600">📅</span>
                      </button>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">結束時間</label>
                      <button 
                        type="button"
                        onClick={() => {
                          setDatePickerTarget('end');
                          setShowInlineDatePicker(true);
                        }}
                        className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-slate-900 flex items-center justify-between text-left shadow-sm hover:border-cyan-500 transition-colors"
                      >
                        <span className="font-medium text-slate-700">{newStudent.endDate.replace(/-/g, '/')}</span>
                        <span className="text-cyan-600">📅</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
              
              <div className="flex space-x-3 mt-6">
                <button 
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="flex-1 bg-slate-100 text-slate-600 font-bold rounded-xl py-4 active:scale-95 transition-transform hover:bg-slate-200"
                >
                  取消
                </button>
                <button 
                  type="submit"
                  className="flex-1 bg-cyan-500 text-white font-bold rounded-xl py-4 active:scale-95 transition-transform shadow-lg shadow-cyan-500/30 hover:bg-cyan-400"
                >
                  建立學員檔案
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}

      {/* Schedule Class Modal */}
      {schedulingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 pb-24 sm:p-6 sm:pb-24">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white/95 backdrop-blur-xl w-full max-w-md rounded-[2.5rem] flex flex-col max-h-[75vh] shadow-[0_0_60px_rgba(0,0,0,0.2)] relative overflow-hidden"
          >
            <div className="p-6 sm:p-8 flex flex-col flex-1 overflow-y-auto no-scrollbar">
              <div className="flex justify-between items-center mb-6 shrink-0">
                <div>
                  <h2 className="text-xl font-bold text-slate-900">預約課程</h2>
                  <p className="text-sm text-slate-500 mt-1">為 <span className="font-bold text-cyan-600">{formatStudentQuotaLabel(schedulingStudent, records)}</span> 排課</p>
                </div>
                <button disabled={scheduleSaving} onClick={() => setSchedulingStudent(null)} className="p-2 bg-slate-100 rounded-full text-slate-500 hover:text-slate-900 transition-colors">
                  <X size={20} />
                </button>
              </div>
              
              {(() => {
                const schedulingQuota = schedulingStudent ? getStudentBookingQuota(schedulingStudent, records) : { rawRemaining: 0, availableToBook: 0 };
                const isZeroQuota = schedulingStudent?.courseType !== 'online' && schedulingQuota.availableToBook <= 0;
                return (
                  <form onSubmit={handleSchedule} className="space-y-4 flex-1">
                    {scheduleError && (
                      <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm font-medium text-rose-800">
                        {scheduleError}
                      </p>
                    )}
                    {isZeroQuota && (
                      <div className="p-3 bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold rounded-xl flex items-center">
                        <span>⚠️ 該學員可排課堂數已為 0 ！</span>
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">日期</label>
                        <button 
                          type="button"
                          disabled={scheduleSaving}
                          onClick={() => {
                            setScheduleError('');
                            setDatePickerTarget('schedule');
                            setShowInlineDatePicker(true);
                          }}
                          className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-slate-900 flex items-center justify-between text-left shadow-sm hover:border-cyan-500 transition-colors"
                        >
                          <span className="font-medium text-slate-700">{scheduleData.date.replace(/-/g, '/')}</span>
                          <span className="text-cyan-600">📅</span>
                        </button>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">時間</label>
                        <button 
                          type="button"
                          disabled={scheduleSaving}
                          onClick={() => {
                            setScheduleError('');
                            setShowInlineTimePicker(true);
                          }}
                          className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-slate-900 flex items-center justify-between text-left shadow-sm hover:border-cyan-500 transition-colors"
                        >
                          <span className="font-medium text-slate-700">{scheduleData.time}</span>
                          <span className="text-cyan-600">🕒</span>
                        </button>
                      </div>
                    </div>
                    
                    {isZeroQuota ? (
                      <button 
                        type="button"
                        onClick={() => {
                          const studentToRenew = schedulingStudent;
                          setSchedulingStudent(null);
                          setRenewingStudent(studentToRenew);
                        }}
                        className="w-full bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl py-4 mt-6 active:scale-95 transition-all shadow-lg shadow-amber-500/30"
                      >
                        💳 立即續課
                      </button>
                    ) : (
                      <button 
                        type="submit"
                        disabled={scheduleSaving}
                        className="w-full bg-cyan-500 text-white font-bold rounded-xl py-4 mt-6 active:scale-95 transition-transform shadow-lg shadow-cyan-500/30 hover:bg-cyan-400 disabled:opacity-60"
                      >
                        {scheduleSaving ? '確認時段中…' : '確認預約'}
                      </button>
                    )}
                  </form>
                );
              })()}
            </div>

          </motion.div>
        </div>
      )}

      {/* Pickers Overlays */}
      <AnimatePresence>
        {showInlineDatePicker && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[999] flex items-center justify-center bg-transparent backdrop-blur-sm p-4 pb-24 sm:p-6 sm:pb-24"
            onClick={() => setShowInlineDatePicker(false)}
          >
            <div onClick={(e) => e.stopPropagation()}>
              <CustomDatePicker 
                value={
                  datePickerTarget === 'start' ? (renewingStudent?.courseType === 'online' ? renewStartDate : newStudent.startDate) : 
                  datePickerTarget === 'end' ? (renewingStudent?.courseType === 'online' ? renewEndDate : newStudent.endDate) : 
                  scheduleData.date
                } 
                allowPast={showAddModal || !!renewingStudent}
                onChange={(date) => {
                  if (datePickerTarget === 'start') {
                    if (renewingStudent?.courseType === 'online') {
                      setRenewStartDate(date);
                    } else {
                      setNewStudent({...newStudent, startDate: date});
                    }
                  } else if (datePickerTarget === 'end') {
                    if (renewingStudent?.courseType === 'online') {
                      setRenewEndDate(date);
                    } else {
                      setNewStudent({...newStudent, endDate: date});
                    }
                  } else {
                    setScheduleData({...scheduleData, date});
                  }
                }} 
                onClose={() => setShowInlineDatePicker(false)} 
              />
            </div>
          </motion.div>
        )}
        {showInlineTimePicker && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[999] flex items-center justify-center bg-transparent backdrop-blur-sm p-4 pb-24 sm:p-6 sm:pb-24"
            onClick={() => setShowInlineTimePicker(false)}
          >
            <div onClick={(e) => e.stopPropagation()}>
              <CustomTimePicker 
                value={scheduleData.time} 
                date={scheduleData.date}
                onChange={(time) => setScheduleData({...scheduleData, time})} 
                onClose={() => setShowInlineTimePicker(false)} 
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Renew Classes Modal */}
      {renewingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-4 pb-24 sm:p-6 sm:pb-24">
          <motion.div 
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white/95 backdrop-blur-xl w-full max-w-md rounded-[2.5rem] p-6 sm:p-8 max-h-[75vh] overflow-y-auto no-scrollbar shadow-[0_0_60px_rgba(0,0,0,0.2)]"
          >
            <div className="flex justify-between items-center mb-6">
              <div>
                <h2 className="text-xl font-bold text-slate-900">學員續課</h2>
                <p className="text-sm text-slate-500 mt-1">為 <span className="font-bold text-emerald-600">{renewingStudent.name}</span> 增加堂數</p>
              </div>
              <button onClick={() => setRenewingStudent(null)} className="p-2 bg-slate-100 rounded-full text-slate-500 hover:text-slate-900 transition-colors">
                ❌
              </button>
            </div>
            
            <form onSubmit={handleRenew} className="space-y-4">
              {renewingStudent.courseType === 'online' ? (
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">課程時間</label>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { id: 'quarter', label: '一季' },
                        { id: 'half', label: '半年' },
                        { id: 'year', label: '一年' }
                      ].map(dur => (
                        <button
                          key={dur.id}
                          type="button"
                          onClick={() => setRenewOnlineDuration(dur.id as any)}
                          className={`py-3 rounded-xl font-bold text-sm transition-all ${
                            renewOnlineDuration === dur.id
                              ? 'bg-cyan-500 text-white shadow-lg shadow-cyan-500/30'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {dur.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">開始時間</label>
                      <button 
                        type="button"
                        onClick={() => {
                          setDatePickerTarget('start');
                          setShowInlineDatePicker(true);
                        }}
                        className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-slate-900 flex items-center justify-between text-left shadow-sm hover:border-cyan-500 transition-colors"
                      >
                        <span className="font-medium text-slate-700">{renewStartDate.replace(/-/g, '/')}</span>
                        <span className="text-cyan-600">📅</span>
                      </button>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 mb-1">結束時間</label>
                      <button 
                        type="button"
                        onClick={() => {
                          setDatePickerTarget('end');
                          setShowInlineDatePicker(true);
                        }}
                        className="w-full bg-white border border-slate-200 rounded-xl px-4 py-3 text-slate-900 flex items-center justify-between text-left shadow-sm hover:border-cyan-500 transition-colors"
                      >
                        <span className="font-medium text-slate-700">{renewEndDate.replace(/-/g, '/')}</span>
                        <span className="text-cyan-600">📅</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">購買堂數</label>
                    <div className="grid grid-cols-3 gap-2 mb-3">
                      {[12, 24, 36].map(amount => (
                        <button
                          key={amount}
                          type="button"
                          onClick={() => {
                            setRenewAmount(amount);
                            setFormError(null);
                          }}
                          className={`py-2 rounded-xl font-bold text-sm transition-all ${
                            renewAmount === amount
                              ? 'bg-cyan-500 text-white shadow-md shadow-cyan-500/30'
                              : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                          }`}
                        >
                          {amount} 堂
                        </button>
                      ))}
                    </div>
                    <div className="relative">
                      <input 
                        type="number" 
                        value={renewAmount}
                        onChange={e => {
                          setRenewAmount(parseInt(e.target.value) || 0);
                          if (formError) setFormError(null);
                        }}
                        className={`w-full bg-white/80 border ${formError ? 'border-red-400 focus:ring-red-500' : 'border-slate-200/60 focus:border-emerald-500 focus:ring-emerald-500'} rounded-xl px-4 py-3 text-slate-900 focus:bg-white focus:ring-1 outline-none transition-all shadow-sm`}
                        placeholder="自訂堂數"
                      />
                      {formError && (
                        <motion.div 
                          initial={{ opacity: 0, y: -10 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="absolute left-0 right-0 top-full mt-1 z-20"
                        >
                          <div className="bg-red-500 text-white text-[10px] px-3 py-1.5 rounded-lg shadow-lg flex items-center space-x-1.5 w-fit">
                            <span>⚠️</span>
                            <span>{formError}</span>
                          </div>
                        </motion.div>
                      )}
                    </div>
                  </div>
                  
                  <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 mt-4">
                    <div className="flex justify-between text-sm mb-2">
                      <span className="text-slate-500">目前剩餘堂數</span>
                      <span className="font-medium text-slate-900">{renewingStudent.remainingClasses || 0} 堂</span>
                    </div>
                    <div className="flex justify-between text-sm mb-2">
                      <span className="text-slate-500">新增堂數</span>
                      <span className="font-medium text-emerald-600">+{renewAmount} 堂</span>
                    </div>
                    <div className="flex justify-between text-sm font-bold pt-2 border-t border-slate-200">
                      <span className="text-slate-700">續課後總剩餘</span>
                      <span className="text-emerald-600">{(renewingStudent.remainingClasses || 0) + renewAmount} 堂</span>
                    </div>
                  </div>
                </>
              )}
              
              <button 
                type="submit"
                className="w-full bg-emerald-500 text-white font-bold rounded-xl py-4 mt-6 active:scale-95 transition-transform shadow-lg shadow-emerald-500/30 hover:bg-emerald-400"
              >
                確認續課
              </button>
            </form>
          </motion.div>
        </div>
      )}

      {viewingRecordId && viewingRecord && (
        <ViewRecordModal
          record={viewingRecord}
          onClose={() => setViewingRecordId(null)}
          onUpdate={onUpdateRecord}
        />
      )}

      {signingRecord && (
        <SigningModal 
          record={signingRecord} 
          onClose={() => setSigningRecord(null)} 
          onSign={(id, coachSig, studentSig) => {
            onSignRecord(id, coachSig, studentSig);
            setSigningRecord(null);
          }} 
        />
      )}
    </div>
  );
}
