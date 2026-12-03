import type { Student, ClassRecord } from '../types';

export type RecordDisplayStatus = 'scheduled' | 'completed' | 'late_pending';

export const isClassCompleted = (record: ClassRecord): boolean => {
  return (
    record.status === 'completed' ||
    (record.status as string) === 'signed' ||
    (record as any).signed === true ||
    Boolean((record as any).signature) ||
    Boolean(record.coachSignature && record.studentSignature)
  );
};

export const isPendingLesson = (
  record: ClassRecord,
  student: { id?: string; name: string }
): boolean => {
  if (record.type === 'custom') return false;
  const matchesStudent =
    (Boolean(record.studentName) && record.studentName === student.name) ||
    (Boolean((record as any).studentId) && (record as any).studentId === student.id);
  if (!matchesStudent) return false;
  return !isClassCompleted(record);
};

export const getStudentBookingQuota = (
  student: Student,
  records: ClassRecord[] = []
): { rawRemaining: number; pendingLessonsCount: number; availableToBook: number } => {
  const rawRemaining = student.remainingClasses ?? (student as any).remainingLessons ?? 0;
  const pendingLessonsCount = records.filter(r => isPendingLesson(r, student)).length;
  const availableToBook = rawRemaining - pendingLessonsCount;
  return {
    rawRemaining,
    pendingLessonsCount,
    availableToBook,
  };
};

export const formatStudentQuotaLabel = (
  student: Student,
  records: ClassRecord[] = []
): string => {
  if (student.courseType === 'online') {
    return `${student.name}（線上課至 ${student.endDate?.replace(/-/g, '/') || '無期限'}）`;
  }
  const { availableToBook, pendingLessonsCount } = getStudentBookingQuota(student, records);
  return `${student.name}（剩餘：${availableToBook}堂 / ${pendingLessonsCount}堂已排課）`;
};

export const getRecordDisplayStatus = (record: ClassRecord): RecordDisplayStatus => {
  if (record.status === 'completed' || (record.coachSignature && record.studentSignature)) return 'completed';
  
  const now = new Date();
  const [year, month, day] = record.date.split('-').map(Number);
  const [hour, minute] = record.time.split(':').map(Number);
  const scheduledTime = new Date(year, month - 1, day, hour, minute);
  
  // Difference in milliseconds
  const diff = now.getTime() - scheduledTime.getTime();
  const diffInHours = diff / (1000 * 60 * 60);
  
  // If it's more than 2 hours past the scheduled time
  if (diffInHours > 2) return 'late_pending';
  
  return 'scheduled';
};

export const getStatusLabel = (status: RecordDisplayStatus) => {
  switch (status) {
    case 'completed': return '已完成';
    case 'late_pending': return '未簽名';
    case 'scheduled': return '待簽名';
    default: return '未知';
  }
};

export const getStatusColorClass = (status: RecordDisplayStatus) => {
  switch (status) {
    case 'completed': return 'bg-cyan-50 text-cyan-600 border-cyan-100';
    case 'late_pending': return 'bg-amber-50 text-amber-600 border-amber-100';
    case 'scheduled': return 'bg-slate-50 text-slate-500 border-slate-200';
    default: return 'bg-slate-50 text-slate-500 border-slate-200';
  }
};

export const formatDateWithWeekday = (dateString: string) => {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return dateString;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const weekday = weekdays[date.getDay()];
  return `${dateString} (${weekday})`;
};

export const formatDateTimeWithWeekday = (dateString: string | number) => {
  if (!dateString) return '';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return String(dateString);
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const weekday = weekdays[date.getDay()];
  
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  
  return `${year}-${month}-${day} (${weekday}) ${hours}:${minutes}`;
};

export const timeToMinutes = (timeStr?: string): number => {
  try {
    if (!timeStr || typeof timeStr !== 'string' || !timeStr.includes(':')) return -1;
    const [hours, minutes] = timeStr.trim().split(':').map(Number);
    return (hours * 60) + (isNaN(minutes) ? 0 : minutes);
  } catch (err) {
    return -1;
  }
};

export const calculateEndTime = (startTime: string) => {
  const [hStr, mStr] = startTime.split(':');
  const hNum = parseInt(hStr, 10);
  const mNum = parseInt(mStr, 10);
  let newH = hNum + 1;
  let newM = mNum;
  if (newH > 23) {
    newH = 23;
    newM = 59;
  }
  return `${newH.toString().padStart(2, '0')}:${newM.toString().padStart(2, '0')}`;
};

export function findScheduleConflict(
  events: { startTime?: string; time?: string; endTime?: string; studentName?: string; title?: string; eventName?: string; name?: string }[],
  time: string,
  endTime: string
): string | undefined {
  const start = timeToMinutes(time);
  const end = timeToMinutes(endTime);
  const conflict = events.find(event => {
    const existingStart = timeToMinutes(event.startTime || event.time);
    if (existingStart === -1) return false;
    const existingEnd = event.endTime ? timeToMinutes(event.endTime) : existingStart + 60;
    return start < existingEnd && end > existingStart;
  });
  if (!conflict) return;
  const name = conflict.studentName || conflict.title || conflict.eventName || conflict.name || '未知';
  return `⚠️ 此時段已有【${name}】行程安排！`;
}
