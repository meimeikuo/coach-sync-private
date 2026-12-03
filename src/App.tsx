import { useState, useEffect } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { collection, onSnapshot, addDoc, updateDoc, doc, query, orderBy, getDoc, getDocFromServer, deleteDoc, writeBatch, where, getDocsFromServer, getDocs, increment, runTransaction } from 'firebase/firestore';
import { auth, db } from './firebase';
import BottomNav from './components/BottomNav';
import Dashboard from './views/Dashboard';
import Students from './views/Students';
import Records from './views/Records';
import CalendarView from './views/CalendarView';
import Login from './views/Login';
import RenewModal from './components/RenewModal';
import { Student, ClassRecord, TabType, PurchaseRecord } from './types';
import { isClassCompleted } from './utils/recordUtils';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabType>('dashboard');
  const [isAddingStudent, setIsAddingStudent] = useState(false);
  const [students, setStudents] = useState<Student[]>([]);
  const [records, setRecords] = useState<ClassRecord[]>([]);
  const [purchaseRecords, setPurchaseRecords] = useState<PurchaseRecord[]>([]);
  const [renewingStudent, setRenewingStudent] = useState<Student | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthReady(true);
    });

    // Test connection to Firestore
    const testConnection = async () => {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
      } catch (error) {
        if (error instanceof Error && error.message.includes('the client is offline')) {
          console.error("Please check your Firebase configuration.");
        }
      }
    };
    testConnection();

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!user) return;

    const studentsQuery = query(collection(db, 'students'), orderBy('joinDate', 'desc'));
    const unsubscribeStudents = onSnapshot(studentsQuery, (snapshot) => {
      const studentsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Student));
      setStudents(studentsData);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'students'));

    const recordsQuery = query(collection(db, 'records'), orderBy('createdAt', 'desc'));
    const unsubscribeRecords = onSnapshot(recordsQuery, (snapshot) => {
      const recordsData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ClassRecord));
      setRecords(recordsData);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'records'));

    const purchasesQuery = query(collection(db, 'purchase_records'), orderBy('createdAt', 'desc'));
    const unsubscribePurchases = onSnapshot(purchasesQuery, (snapshot) => {
      const purchasesData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PurchaseRecord));
      setPurchaseRecords(purchasesData);
    }, (error) => handleFirestoreError(error, OperationType.LIST, 'purchase_records'));

    return () => {
      unsubscribeStudents();
      unsubscribeRecords();
      unsubscribePurchases();
    };
  }, [user]);

  const handleLoginSuccess = () => {
    // Auth state is handled by onAuthStateChanged
  };

  const handleLogout = async () => {
    try {
      await auth.signOut();
    } catch (error) {
      console.error('Logout error:', error);
    }
  };

  if (!isAuthReady) return null;

  if (!user) {
    return <Login onLoginSuccess={handleLoginSuccess} />;
  }

  const handleAddStudent = async (studentData: Omit<Student, 'id' | 'joinDate'>) => {
    try {
      const path = 'students';
      const now = new Date();
      const localDate = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;
      
      const initialRemainingClasses = studentData.remainingClasses ?? studentData.totalClasses ?? 0;
      const docRef = doc(collection(db, path));
      const purchaseRef = doc(collection(db, 'purchase_records'));
      const batch = writeBatch(db);
      batch.set(docRef, {
        ...studentData,
        remainingClasses: initialRemainingClasses,
        joinDate: localDate
      });

      batch.set(purchaseRef, {
        studentId: docRef.id,
        studentName: studentData.name,
        purchasedAmount: studentData.totalClasses,
        purchaseDate: localDate,
        previousTotal: 0,
        type: 'initial',
        createdAt: Date.now(),
        ...(studentData.courseType === 'online' ? { onlineDuration: studentData.onlineDuration } : { initialRemainingClasses })
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'students');
    }
  };

  const handleScheduleClass = async (recordData: Partial<ClassRecord>) => {
    try {
      const path = 'records';
      const type = recordData.type || 'class';
      
      let endTime = recordData.endTime;
      if (!endTime && recordData.time) {
        const [hStr, mStr] = recordData.time.split(':');
        const hNum = parseInt(hStr, 10);
        const mNum = parseInt(mStr, 10);
        let newH = hNum + 1;
        if (newH > 23) newH = 23;
        endTime = `${newH.toString().padStart(2, '0')}:${mNum.toString().padStart(2, '0')}`;
      }

      const dataToSave = {
        ...recordData,
        type,
        endTime,
        status: 'scheduled',
        createdAt: new Date().toISOString()
      };
      delete dataToSave.id;

      await addDoc(collection(db, path), dataToSave);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'records');
    }
  };

  const handleSignRecord = async (id: string, coachSig: string, studentSig: string) => {
    try {
      const recordRef = doc(db, 'records', id);
      const initialSnapshot = await getDocFromServer(recordRef);
      if (!initialSnapshot.exists()) throw new Error('找不到課程紀錄。');
      const initialRecord = { ...initialSnapshot.data(), id } as ClassRecord;
      if (isClassCompleted(initialRecord)) return;
      if (initialRecord.type === 'custom') throw new Error('自訂行程無法簽課。');

      let studentId = initialRecord.studentId;
      if (!studentId) {
        const matches = await getDocsFromServer(query(collection(db, 'students'), where('name', '==', initialRecord.studentName)));
        if (matches.size !== 1) throw new Error('無法唯一確認此課程的學員。');
        studentId = matches.docs[0].id;
      }
      const studentRef = doc(db, 'students', studentId);

      await runTransaction(db, async transaction => {
        const recordSnapshot = await transaction.get(recordRef);
        if (!recordSnapshot.exists()) throw new Error('找不到課程紀錄。');
        const record = { ...recordSnapshot.data(), id } as ClassRecord;
        if (isClassCompleted(record)) return;

        const studentSnapshot = await transaction.get(studentRef);
        if (
          !studentSnapshot.exists() ||
          record.type === 'custom' ||
          (record.studentId ? record.studentId !== studentRef.id : record.studentName !== studentSnapshot.data().name)
        ) {
          throw new Error('課程與學員資料已變更，請重新確認。');
        }

        const student = studentSnapshot.data();
        if (student.courseType !== 'online') {
          const remaining = student.remainingClasses ?? student.remainingLessons;
          if (!Number.isFinite(remaining)) throw new Error('學員剩餘堂數有誤，請先核對。');
          transaction.update(studentRef, { remainingClasses: remaining - 1 });
        }

        transaction.update(recordRef, {
          studentId: studentRef.id,
          status: 'completed',
          coachSignature: coachSig,
          studentSignature: studentSig,
          signedAt: new Date().toISOString()
        });
      });
    } catch (error) {
      console.error('Signing failed:', error);
      alert('簽課未完成。請重新開啟課程確認狀態後再試。');
    }
  };

  const handleRenewClasses = async (studentId: string, additionalClasses: number) => {
    try {
      const studentRef = doc(db, 'students', studentId);
      const studentSnap = await getDoc(studentRef);
      
      if (studentSnap.exists()) {
        const studentData = studentSnap.data() as Student;
        const now = new Date();
        const localDate = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;

        await updateDoc(studentRef, {
          totalClasses: increment(additionalClasses),
          remainingClasses: increment(additionalClasses)
        });

        // Create renewal purchase record
        await addDoc(collection(db, 'purchase_records'), {
          studentId: studentId,
          studentName: studentData.name,
          purchasedAmount: additionalClasses,
          purchaseDate: localDate,
          previousTotal: studentData.totalClasses || 0,
          type: 'renewal',
          createdAt: Date.now()
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `students/${studentId}`);
    }
  };

  const handleRenewOnlineClasses = async (studentId: string, duration: 'quarter' | 'half' | 'year', startDate: string, endDate: string) => {
    try {
      const studentRef = doc(db, 'students', studentId);
      const studentSnap = await getDoc(studentRef);
      
      if (studentSnap.exists()) {
        const studentData = studentSnap.data() as Student;
        const now = new Date();
        const localDate = `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}`;

        await updateDoc(studentRef, {
          onlineDuration: duration,
          startDate: startDate,
          endDate: endDate
        });

        // Create renewal purchase record
        await addDoc(collection(db, 'purchase_records'), {
          studentId: studentId,
          studentName: studentData.name,
          purchasedAmount: 0,
          purchaseDate: localDate,
          previousTotal: 0,
          type: 'renewal',
          createdAt: Date.now(),
          onlineDuration: duration
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `students/${studentId}`);
    }
  };

  const handleUpdateStudentName = async (studentId: string, newName: string) => {
    try {
      const studentRef = doc(db, 'students', studentId);
      const studentSnap = await getDoc(studentRef);
      
      if (studentSnap.exists()) {
        const oldName = studentSnap.data().name;
        
        // Update student name
        await updateDoc(studentRef, {
          name: newName
        });

        // Update all records with the old name
        const recordsQuery = query(collection(db, 'records'), where('studentName', '==', oldName));
        const recordsSnap = await getDocs(recordsQuery);
        
        const batch = writeBatch(db);
        recordsSnap.forEach(doc => {
          batch.update(doc.ref, { studentName: newName });
        });
        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `students/${studentId}`);
    }
  };

  const handleDeleteStudent = async (studentId: string) => {
    try {
      const studentRef = doc(db, 'students', studentId);
      const studentSnap = await getDoc(studentRef);
      
      if (studentSnap.exists()) {
        const studentName = studentSnap.data().name;
        
        // Delete student
        await deleteDoc(studentRef);

        const batch = writeBatch(db);

        // Delete all records associated with the student
        const recordsQuery = query(collection(db, 'records'), where('studentName', '==', studentName));
        const recordsSnap = await getDocs(recordsQuery);
        recordsSnap.forEach(doc => {
          batch.delete(doc.ref);
        });

        // Delete purchase records
        const purchaseRecordsQuery = query(collection(db, 'purchase_records'), where('studentId', '==', studentId));
        const purchaseRecordsSnap = await getDocs(purchaseRecordsQuery);
        purchaseRecordsSnap.forEach(doc => {
          batch.delete(doc.ref);
        });

        // Delete old purchases
        const oldPurchasesQuery = query(collection(db, 'purchases'), where('studentId', '==', studentId));
        const oldPurchasesSnap = await getDocs(oldPurchasesQuery);
        oldPurchasesSnap.forEach(doc => {
          batch.delete(doc.ref);
        });

        await batch.commit();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `students/${studentId}`);
    }
  };

  const handleUpdateRecord = async (id: string, date: string, time: string, endTime?: string) => {
    try {
      const recordRef = doc(db, 'records', id);
      const updateData: any = {
        date,
        time
      };
      if (endTime) {
        updateData.endTime = endTime;
      } else {
        const [hStr, mStr] = time.split(':');
        const hNum = parseInt(hStr, 10);
        const mNum = parseInt(mStr, 10);
        let newH = hNum + 1;
        if (newH > 23) newH = 23;
        updateData.endTime = `${newH.toString().padStart(2, '0')}:${mNum.toString().padStart(2, '0')}`;
      }
      await updateDoc(recordRef, updateData);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `records/${id}`);
    }
  };

  const handleDeleteRecord = async (id: string) => {
    try {
      const recordRef = doc(db, 'records', id);
      await deleteDoc(recordRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `records/${id}`);
    }
  };

  return (
    <div className="h-full w-full bg-[#f8fafc] flex items-center justify-center sm:p-4 font-sans text-slate-900 relative overflow-hidden">
      {/* Techy Grid Background */}
      <div className="absolute inset-0 bg-[linear-gradient(to_right,#8080800a_1px,transparent_1px),linear-gradient(to_bottom,#8080800a_1px,transparent_1px)] bg-[size:24px_24px]"></div>

      {/* Ambient Background Glows */}
      <div className="absolute top-0 left-0 w-full h-full overflow-hidden pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[70%] h-[70%] rounded-full bg-cyan-400/20 blur-[120px]" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[70%] h-[70%] rounded-full bg-blue-400/20 blur-[120px]" />
        <div className="absolute top-[40%] right-[-20%] w-[50%] h-[50%] rounded-full bg-indigo-400/10 blur-[100px]" />
      </div>

      {/* Mobile App Container */}
      <div className="w-full h-full sm:h-[844px] sm:max-w-[390px] bg-white/70 backdrop-blur-3xl sm:rounded-[40px] sm:shadow-[0_0_50px_rgba(0,0,0,0.1)] relative overflow-hidden flex flex-col border-slate-200/50 sm:border-[8px]">
        
        {/* Main Content Area */}
        <div className={`flex-1 overflow-hidden z-10 ${activeTab === 'calendar' ? '' : 'pb-24 sm:pb-16'}`}>
          {activeTab === 'dashboard' && (
            <Dashboard 
              students={students} 
              records={records} 
              onNavigate={setActiveTab} 
              onSignRecord={handleSignRecord} 
              onUpdateRecord={handleUpdateRecord} 
              onScheduleClass={handleScheduleClass} 
              onAddStudentClick={() => { setActiveTab('students'); setIsAddingStudent(true); }}
              onOpenRenew={(student) => setRenewingStudent(student)}
            />
          )}
          {activeTab === 'students' && (
            <Students 
              students={students} 
              records={records} 
              purchaseRecords={purchaseRecords} 
              isAddingStudent={isAddingStudent} 
              onAddModalClose={() => setIsAddingStudent(false)} 
              onAddStudent={handleAddStudent} 
              onScheduleClass={handleScheduleClass} 
              onRenewClasses={handleRenewClasses} 
              onRenewOnlineClasses={handleRenewOnlineClasses} 
              onDeleteStudent={handleDeleteStudent} 
              onUpdateRecord={handleUpdateRecord} 
              onUpdateStudentName={handleUpdateStudentName} 
              onSignRecord={handleSignRecord} 
            />
          )}
          {activeTab === 'records' && (
            <Records 
              records={records} 
              onSignRecord={handleSignRecord} 
              onUpdateRecord={handleUpdateRecord} 
            />
          )}
          {activeTab === 'calendar' && (
            <CalendarView 
              students={students} 
              records={records} 
              onScheduleClass={handleScheduleClass} 
              onUpdateRecord={handleUpdateRecord} 
              onDeleteRecord={handleDeleteRecord} 
              onSignRecord={handleSignRecord} 
              onOpenRenew={(student) => setRenewingStudent(student)}
            />
          )}
        </div>

        {/* Global Renew Modal */}
        {renewingStudent && (
          <RenewModal
            student={renewingStudent}
            onClose={() => setRenewingStudent(null)}
            onRenewClasses={handleRenewClasses}
            onRenewOnlineClasses={handleRenewOnlineClasses}
          />
        )}

        {/* Bottom Navigation */}
        <div className="z-20">
          <BottomNav activeTab={activeTab} onChange={setActiveTab} />
        </div>
      </div>
    </div>
  );
}
