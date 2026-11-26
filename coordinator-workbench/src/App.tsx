import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

const CORE_API_URL = import.meta.env.VITE_CORE_API_URL ?? 'http://localhost:8000/api/v1';

type Patient = {
  id: string;
  external_id: string;
  given_name: string;
  family_name: string;
  email: string;
  study_id: string;
  protocol_id: string | null;
  drug_id: string | null;
  study_arm: string | null;
  site_id: string;
  is_active: boolean;
};

type ConversationMessage = {
  id: string;
  sender: 'patient' | 'coordinator' | 'assistant';
  body: string;
  created_at: string;
  read_at: string | null;
};

type CoordinatorUnreadMessage = {
  id: string;
  patient_id: string;
  patient_given_name: string;
  patient_family_name: string;
  body: string;
  created_at: string;
};

type WorkbenchSection = 'patients' | 'studies' | 'study-documents' | 'coordinator-assistant' | 'notifications' | 'settings' | 'activity' | 'about';
const TOAST_PREFERENCE_KEY = 'clinical-connect-coordinator-toast-enabled';
const STAFF_TOKEN_KEY = 'clinical-connect-staff-token';

type Coordinator = {
  id: string;
  email: string;
  full_name: string;
  role: 'admin' | 'coordinator';
  is_active: boolean;
  created_at: string;
  last_login_at: string | null;
};

type CoordinatorActivity = {
  id: string;
  coordinator_id: string | null;
  full_name: string | null;
  email: string | null;
  event_type: 'login' | 'login_failed' | 'logout' | 'message_read';
  patient_id: string | null;
  message_id: string | null;
  details: Record<string, string> | null;
  created_at: string;
};

type CoordinatorAccessRequest = {
  id: string;
  email: string;
  full_name: string;
  status: 'pending';
  notification_status: 'sent' | 'failed' | 'not_configured' | 'pending';
  notification_error: string | null;
  created_at: string;
};

type Appointment = {
  id: string;
  patient_id: string;
  title: string;
  location: string | null;
  starts_at: string;
  status: 'scheduled' | 'cancelled';
  email_deliveries: AppointmentEmailDelivery[];
};

type AppointmentEmailDelivery = {
  id: string;
  email_type: 'confirmation' | 'reminder_24_hours';
  scheduled_for: string;
  status: 'pending' | 'sending' | 'sent' | 'failed';
  attempts: number;
  last_attempt_at: string | null;
  sent_at: string | null;
  last_error: string | null;
  smtp_configured: boolean;
};

type StudyDocument = {
  id: string;
  study_id: string;
  protocol_id: string | null;
  drug_id: string;
  site_id: string | null;
  study_arm: string | null;
  document_type: string;
  version: string;
  document_status: string;
  patient_specific: boolean;
  approved_at: string | null;
  effective_from: string | null;
  effective_to: string | null;
  original_filename: string;
  size_bytes: number;
  created_at: string;
};

type DocumentPatient = Pick<
  Patient,
  'id' | 'external_id' | 'given_name' | 'family_name' | 'study_id' | 'protocol_id' | 'drug_id' | 'site_id' | 'study_arm'
>;

type Study = {
  study_id: string;
  name: string;
  protocol_id: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
};

type CoordinatorAssistantDocumentSource = {
  title: string;
  document_type: string;
  version: string;
  drug_id: string;
  page: number;
};

type CoordinatorAssistantWebSource = {
  title: string;
  url: string;
  published_date: string | null;
};

type CoordinatorAssistantTurn = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  document_sources: CoordinatorAssistantDocumentSource[];
  web_sources: CoordinatorAssistantWebSource[];
  web_search_performed: boolean;
  web_search_notice: string | null;
};

const STUDY_DOCUMENT_TYPES = [
  ['study_protocol', 'Study protocol'],
  ['protocol_amendment', 'Protocol amendment'],
  ['informed_consent_form', 'Informed consent form'],
  ['investigator_brochure', 'Investigator brochure'],
  ['patient_handbook', 'Patient handbook'],
  ['visit_schedule', 'Visit schedule'],
  ['patient_faq', 'Patient FAQ'],
  ['site_instructions', 'Site instructions'],
  ['sop', 'Standard operating procedure'],
  ['other', 'Other'],
] as const;

export default function App() {
  const [section, setSection] = useState<WorkbenchSection>('patients');
  const [token, setToken] = useState(() => sessionStorage.getItem(STAFF_TOKEN_KEY));
  const [staff, setStaff] = useState<Coordinator | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [accessRequestOpen, setAccessRequestOpen] = useState(false);
  const [accessRequestName, setAccessRequestName] = useState('');
  const [accessRequestEmail, setAccessRequestEmail] = useState('');
  const [accessRequestPassword, setAccessRequestPassword] = useState('');
  const [accessRequestFeedback, setAccessRequestFeedback] = useState('');
  const [team, setTeam] = useState<Coordinator[]>([]);
  const [accessRequests, setAccessRequests] = useState<CoordinatorAccessRequest[]>([]);
  const [activity, setActivity] = useState<CoordinatorActivity[]>([]);
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<'admin' | 'coordinator'>('coordinator');
  const [toastEnabled, setToastEnabled] = useState(
    () => localStorage.getItem(TOAST_PREFERENCE_KEY) !== 'false',
  );
  const [patients, setPatients] = useState<Patient[]>([]);
  const [search, setSearch] = useState('');
  const [selectedStudyId, setSelectedStudyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [patientContextTarget, setPatientContextTarget] = useState<Patient | null>(null);
  const [patientContextDraft, setPatientContextDraft] = useState({
    study_id: '',
    protocol_id: '',
    drug_id: '',
    study_arm: '',
    site_id: '',
  });
  const [savingPatientContext, setSavingPatientContext] = useState(false);
  const [conversation, setConversation] = useState<ConversationMessage[]>([]);
  const conversationScrollRef = useRef<HTMLDivElement>(null);
  const [unreadMessages, setUnreadMessages] = useState<CoordinatorUnreadMessage[]>([]);
  const [notificationToast, setNotificationToast] = useState<CoordinatorUnreadMessage | null>(null);
  const seenUnreadMessageIds = useRef(new Set<string>());
  const locallyReadMessageIds = useRef(new Set<string>());
  const unreadRequestId = useRef(0);
  const initializedUnreadMessages = useRef(false);
  const [replyDraft, setReplyDraft] = useState('');
  const [appointmentPatient, setAppointmentPatient] = useState<Patient | null>(null);
  const [appointmentTitle, setAppointmentTitle] = useState('Doctor appointment');
  const [appointmentLocation, setAppointmentLocation] = useState('');
  const [appointmentTime, setAppointmentTime] = useState('');
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [studyDocuments, setStudyDocuments] = useState<StudyDocument[]>([]);
  const [studyDocumentsLoading, setStudyDocumentsLoading] = useState(false);
  const [studyDocumentUploading, setStudyDocumentUploading] = useState(false);
  const [documentPatientTarget, setDocumentPatientTarget] = useState<StudyDocument | null>(null);
  const [documentPatients, setDocumentPatients] = useState<DocumentPatient[]>([]);
  const [documentPatientIds, setDocumentPatientIds] = useState<string[]>([]);
  const [documentPatientsLoading, setDocumentPatientsLoading] = useState(false);
  const [documentPatientsSaving, setDocumentPatientsSaving] = useState(false);
  const [studyDocumentNotice, setStudyDocumentNotice] = useState('');
  const [studies, setStudies] = useState<Study[]>([]);
  const [studiesLoading, setStudiesLoading] = useState(false);
  const [assistantStudyId, setAssistantStudyId] = useState('');
  const [assistantDrugId, setAssistantDrugId] = useState('');
  const [assistantQuestion, setAssistantQuestion] = useState('');
  const [assistantTurns, setAssistantTurns] = useState<CoordinatorAssistantTurn[]>([]);
  const [assistantLoading, setAssistantLoading] = useState(false);
  const [assistantError, setAssistantError] = useState('');
  const [studySaving, setStudySaving] = useState(false);
  const [studyManageTarget, setStudyManageTarget] = useState<Study | null>(null);
  const [studyNotice, setStudyNotice] = useState('');
  const [studyDetailsDraft, setStudyDetailsDraft] = useState({ name: '', protocol_id: '', description: '' });
  const [patientAssignmentDraft, setPatientAssignmentDraft] = useState({
    patient_id: '',
    protocol_id: '',
    drug_id: '',
    study_arm: '',
    site_id: '',
  });

  useLayoutEffect(() => {
    if (!selectedPatient) return;
    const conversationElement = conversationScrollRef.current;
    if (conversationElement) {
      conversationElement.scrollTop = conversationElement.scrollHeight;
    }
  }, [selectedPatient?.id, conversation]);

  const authorizedFetch = useCallback((url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return fetch(url, { ...init, headers }).then((response) => {
      if (response.status === 401 && token) {
        sessionStorage.removeItem(STAFF_TOKEN_KEY);
        setToken(null);
        setStaff(null);
        setPatients([]);
        setSelectedPatient(null);
        setPatientContextTarget(null);
        setConversation([]);
        setUnreadMessages([]);
        setNotificationToast(null);
        setAppointmentPatient(null);
        setAppointments([]);
        setStudyDocuments([]);
        setStudies([]);
        setStudies([]);
        setStudyManageTarget(null);
        setError('Your staff session has expired. Please sign in again.');
      }
      return response;
    });
  }, [token]);

  useEffect(() => {
    let mounted = true;
    const verifySession = async () => {
      if (!token) {
        setAuthChecking(false);
        return;
      }
      try {
        const response = await fetch(`${CORE_API_URL}/coordinator-auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) throw new Error('Staff session expired.');
        const account: Coordinator = await response.json();
        if (mounted) setStaff(account);
      } catch {
        sessionStorage.removeItem(STAFF_TOKEN_KEY);
        if (mounted) {
          setToken(null);
          setStaff(null);
        }
      } finally {
        if (mounted) setAuthChecking(false);
      }
    };
    void verifySession();
    return () => { mounted = false; };
  }, []);

  const signIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    try {
      const response = await fetch(`${CORE_API_URL}/coordinator-auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not sign in.');
      sessionStorage.setItem(STAFF_TOKEN_KEY, data.access_token);
      setToken(data.access_token);
      setStaff(data.coordinator);
      setLoginPassword('');
      setSection('patients');
      setLoading(true);
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : 'Could not sign in.');
    }
  };

  const submitAccessRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setAccessRequestFeedback('');
    try {
      const response = await fetch(`${CORE_API_URL}/coordinator-auth/access-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: accessRequestName,
          email: accessRequestEmail,
          password: accessRequestPassword,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not submit the access request.');
      setAccessRequestName('');
      setAccessRequestEmail('');
      setAccessRequestPassword('');
      setAccessRequestOpen(false);
      setAccessRequestFeedback(data.message);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not submit the access request.');
    }
  };

  const signOut = () => {
    void authorizedFetch(`${CORE_API_URL}/coordinator-auth/logout`, { method: 'POST' });
    sessionStorage.removeItem(STAFF_TOKEN_KEY);
    setToken(null);
    setStaff(null);
    setPatients([]);
    setUnreadMessages([]);
    setSelectedPatient(null);
    setPatientContextTarget(null);
    setConversation([]);
    setNotificationToast(null);
    setAppointmentPatient(null);
    setAppointments([]);
    setStudyDocuments([]);
    setTeam([]);
    setAccessRequests([]);
    setActivity([]);
    setAssistantTurns([]);
    setAssistantQuestion('');
    setAssistantError('');
    setSection('patients');
  };

  const loadWorkbench = useCallback(async () => {
    if (!staff) return;
    setError('');
    try {
      const patientsResponse = await authorizedFetch(`${CORE_API_URL}/patients?limit=100`);
      if (!patientsResponse.ok) {
        throw new Error('The core service returned an error while loading patients.');
      }
      const patientData: Patient[] = await patientsResponse.json();
      setPatients(patientData);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load patients.');
    } finally {
      setLoading(false);
    }
  }, [authorizedFetch, staff]);

  const loadStudyDocuments = useCallback(async () => {
    setStudyDocumentsLoading(true);
    setError('');
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/study-documents`);
      if (!response.ok) throw new Error('Could not load study documents.');
      setStudyDocuments(await response.json() as StudyDocument[]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load study documents.');
    } finally {
      setStudyDocumentsLoading(false);
    }
  }, [authorizedFetch]);

  const loadStudies = useCallback(async () => {
    setStudiesLoading(true);
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/studies`);
      if (!response.ok) throw new Error('Could not load studies.');
      setStudies(await response.json() as Study[]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load studies.');
    } finally {
      setStudiesLoading(false);
    }
  }, [authorizedFetch]);

  const askCoordinatorAssistant = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const question = assistantQuestion.trim();
    if (!question || !assistantStudyId || assistantLoading) return;
    setAssistantLoading(true);
    setAssistantError('');
    setAssistantQuestion('');
    const userTurn: CoordinatorAssistantTurn = {
      id: crypto.randomUUID(),
      role: 'user',
      content: question,
      document_sources: [],
      web_sources: [],
      web_search_performed: false,
      web_search_notice: null,
    };
    const history = assistantTurns.slice(-8).map(({ role, content }) => ({ role, content }));
    setAssistantTurns((current) => [...current, userTurn]);
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          study_id: assistantStudyId,
          drug_id: assistantDrugId || null,
          question,
          history,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not get coordinator support.');
      const replyTurn: CoordinatorAssistantTurn = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: data.answer,
        document_sources: data.document_sources,
        web_sources: data.web_sources,
        web_search_performed: data.web_search_performed,
        web_search_notice: data.web_search_notice,
      };
      setAssistantTurns((current) => [...current, replyTurn]);
    } catch (askError) {
      setAssistantQuestion(question);
      setAssistantTurns((current) => current.filter((turn) => turn.id !== userTurn.id));
      setAssistantError(askError instanceof Error ? askError.message : 'Could not get coordinator support.');
    } finally {
      setAssistantLoading(false);
    }
  };

  const createStudy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError('');
    setStudyNotice('');
    setStudySaving(true);
    const formData = new FormData(form);
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/studies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          study_id: formData.get('study_id'),
          name: formData.get('name'),
          protocol_id: formData.get('protocol_id') || null,
          description: formData.get('description') || null,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not create the study.');
      form.reset();
      setStudyNotice(`Study ${data.study_id} was created.`);
      await loadStudies();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create the study.');
    } finally {
      setStudySaving(false);
    }
  };

  const openStudyManager = (study: Study) => {
    setError('');
    setStudyManageTarget(study);
    setStudyDetailsDraft({
      name: study.name,
      protocol_id: study.protocol_id ?? '',
      description: study.description ?? '',
    });
    setPatientAssignmentDraft({
      patient_id: '',
      protocol_id: study.protocol_id ?? '',
      drug_id: '',
      study_arm: '',
      site_id: '',
    });
  };

  const saveStudyDetails = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!studyManageTarget) return;
    setError('');
    setStudyNotice('');
    setStudySaving(true);
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/studies/${encodeURIComponent(studyManageTarget.study_id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: studyDetailsDraft.name,
            protocol_id: studyDetailsDraft.protocol_id || null,
            description: studyDetailsDraft.description || null,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not update the study.');
      setStudies((current) => current.map((study) => (
        study.study_id === data.study_id ? data as Study : study
      )));
      setStudyManageTarget(data as Study);
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Could not update the study.');
    } finally {
      setStudySaving(false);
    }
  };

  const assignPatientToStudy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!studyManageTarget || !patientAssignmentDraft.patient_id) return;
    setError('');
    setStudySaving(true);
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/patients/${patientAssignmentDraft.patient_id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            study_id: studyManageTarget.study_id,
            protocol_id: patientAssignmentDraft.protocol_id || null,
            drug_id: patientAssignmentDraft.drug_id || null,
            study_arm: patientAssignmentDraft.study_arm || null,
            site_id: patientAssignmentDraft.site_id,
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not assign this patient to the study.');
      const updatedPatient = data as Patient;
      setPatients((current) => current.map((patient) => (
        patient.id === updatedPatient.id ? updatedPatient : patient
      )));
      setPatientAssignmentDraft((current) => ({ ...current, patient_id: '' }));
    } catch (assignError) {
      setError(assignError instanceof Error ? assignError.message : 'Could not assign this patient to the study.');
    } finally {
      setStudySaving(false);
    }
  };

  const uploadStudyDocument = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError('');
    setStudyDocumentNotice('');
    setStudyDocumentUploading(true);
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/study-documents`, {
        method: 'POST',
        body: new FormData(form),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.detail === 'string' ? data.detail : 'Could not upload the study document.');
      }
      form.reset();
      setStudyDocumentNotice('PDF uploaded and added to the catalog as Pending review. It is not available to the assistant.');
      await loadStudyDocuments();
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'Could not upload the study document.');
    } finally {
      setStudyDocumentUploading(false);
    }
  };

  const downloadStudyDocument = async (document: StudyDocument) => {
    setError('');
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/study-documents/${document.id}/file`,
      );
      if (!response.ok) throw new Error('Could not download the study document.');
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = window.document.createElement('a');
      link.href = objectUrl;
      link.download = document.original_filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : 'Could not download the study document.');
    }
  };

  useEffect(() => {
    if (staff) void loadWorkbench();
  }, [loadWorkbench]);

  useEffect(() => {
    if (staff && (section === 'study-documents' || section === 'coordinator-assistant')) {
      void loadStudyDocuments();
    }
  }, [loadStudyDocuments, section, staff]);

  useEffect(() => {
    if (staff) void loadStudies();
  }, [loadStudies, staff]);

  const studyGroups = useMemo(() => {
    const counts = new Map<string, number>();
    patients.forEach((patient) => counts.set(patient.study_id, (counts.get(patient.study_id) ?? 0) + 1));
    return [...counts].sort(([studyA], [studyB]) => studyA.localeCompare(studyB));
  }, [patients]);

  const visiblePatients = useMemo(() => {
    const term = search.trim().toLowerCase();
    return patients.filter((patient) =>
      (!selectedStudyId || patient.study_id === selectedStudyId)
      && (!term || [
        patient.external_id,
        patient.given_name,
        patient.family_name,
        patient.email,
        patient.study_id,
        patient.site_id,
      ].some((value) => value.toLowerCase().includes(term))),
    );
  }, [patients, search, selectedStudyId]);

  const documentAssignablePatients = useMemo((): DocumentPatient[] => {
    if (!documentPatientTarget) return [];
    const compatiblePatients = patients
      .filter((patient) => (
        patient.study_id === documentPatientTarget.study_id
        && (
          patient.drug_id === documentPatientTarget.drug_id
          || (
            patient.drug_id === null
            && documentPatientTarget.protocol_id === 'CDC-GENERAL-REFERENCE'
          )
        )
        && (
          !documentPatientTarget.protocol_id
          || documentPatientTarget.protocol_id === 'CDC-GENERAL-REFERENCE'
          || patient.protocol_id === documentPatientTarget.protocol_id
        )
        && (!documentPatientTarget.site_id || patient.site_id === documentPatientTarget.site_id)
        && (!documentPatientTarget.study_arm || patient.study_arm === documentPatientTarget.study_arm)
      ))
      .map((patient): DocumentPatient => ({
        id: patient.id,
        external_id: patient.external_id,
        given_name: patient.given_name,
        family_name: patient.family_name,
        study_id: patient.study_id,
        protocol_id: patient.protocol_id,
        drug_id: patient.drug_id,
        site_id: patient.site_id,
        study_arm: patient.study_arm,
      }));
    return [...new Map(
      [...compatiblePatients, ...documentPatients].map((patient) => [patient.id, patient] as const),
    ).values()];
  }, [documentPatientTarget, documentPatients, patients]);

  const togglePatient = async (patient: Patient) => {
    setUpdatingId(patient.id);
    setError('');
    try {
      const response = patient.is_active
        ? await authorizedFetch(`${CORE_API_URL}/patients/${patient.id}`, { method: 'DELETE' })
        : await authorizedFetch(`${CORE_API_URL}/patients/${patient.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ is_active: true }),
          });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.detail ?? 'Could not update this patient.');
      }
      await loadWorkbench();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Could not update this patient.');
    } finally {
      setUpdatingId(null);
    }
  };

  const openPatientContext = (patient: Patient) => {
    setError('');
    setPatientContextTarget(patient);
    setPatientContextDraft({
      study_id: patient.study_id,
      protocol_id: patient.protocol_id ?? '',
      drug_id: patient.drug_id ?? '',
      study_arm: patient.study_arm ?? '',
      site_id: patient.site_id,
    });
  };

  const savePatientContext = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!patientContextTarget) return;
    setSavingPatientContext(true);
    setError('');
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/patients/${patientContextTarget.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          study_id: patientContextDraft.study_id,
          protocol_id: patientContextDraft.protocol_id || null,
          drug_id: patientContextDraft.drug_id || null,
          study_arm: patientContextDraft.study_arm || null,
          site_id: patientContextDraft.site_id,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not save this patient’s trial assignment.');
      const updatedPatient = data as Patient;
      setPatients((current) => current.map((patient) => (
        patient.id === updatedPatient.id ? updatedPatient : patient
      )));
      setSelectedStudyId(updatedPatient.study_id);
      setPatientContextTarget(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save this patient’s trial assignment.');
    } finally {
      setSavingPatientContext(false);
    }
  };

  const approveStudyDocument = async (document: StudyDocument) => {
    setError('');
    setStudyDocumentNotice('');
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/study-documents/${document.id}/approve`,
        { method: 'POST' },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not approve this document.');
      const approvedDocument = data as StudyDocument;
      setStudyDocuments((current) => current.map((item) => (
        item.id === approvedDocument.id ? approvedDocument : item
      )));
      setStudyDocumentNotice(`${approvedDocument.original_filename} is approved and may be used for matching patient trial questions.`);
    } catch (approvalError) {
      setError(approvalError instanceof Error ? approvalError.message : 'Could not approve this document.');
    }
  };

  const openDocumentPatients = async (document: StudyDocument) => {
    setError('');
    setStudyDocumentNotice('');
    setDocumentPatientTarget(document);
    setDocumentPatients([]);
    setDocumentPatientIds([]);
    setDocumentPatientsLoading(true);
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/study-documents/${document.id}/patients`,
      );
      const assignedPatients = await response.json();
      if (!response.ok) throw new Error(assignedPatients.detail ?? 'Could not load patient assignments.');
      const assigned = assignedPatients as DocumentPatient[];
      setDocumentPatients(assigned);
      setDocumentPatientIds(assigned.map((patient) => patient.id));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load patient assignments.');
    } finally {
      setDocumentPatientsLoading(false);
    }
  };

  const saveDocumentPatients = async () => {
    if (!documentPatientTarget || documentPatientIds.length === 0) return;
    setError('');
    setStudyDocumentNotice('');
    setDocumentPatientsSaving(true);
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/study-documents/${documentPatientTarget.id}/patients`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ patient_ids: documentPatientIds }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not save patient assignments.');
      const assigned = data as DocumentPatient[];
      setDocumentPatients(assigned);
      setStudyDocuments((current) => current.map((document) => (
        document.id === documentPatientTarget.id
          ? { ...document, patient_specific: true }
          : document
      )));
      setDocumentPatientTarget((current) => current ? { ...current, patient_specific: true } : current);
      setStudyDocumentNotice(
        `${documentPatientTarget.original_filename} is restricted to ${assigned.length} selected patient${assigned.length === 1 ? '' : 's'}.`,
      );
      setDocumentPatientTarget(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save patient assignments.');
    } finally {
      setDocumentPatientsSaving(false);
    }
  };

  const makeDocumentStudyWide = async () => {
    if (!documentPatientTarget) return;
    setError('');
    setStudyDocumentNotice('');
    setDocumentPatientsSaving(true);
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/study-documents/${documentPatientTarget.id}/study-wide`,
        { method: 'POST' },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not update document availability.');
      setStudyDocuments((current) => current.map((document) => (
        document.id === documentPatientTarget.id
          ? { ...document, patient_specific: false }
          : document
      )));
      setStudyDocumentNotice(`${documentPatientTarget.original_filename} is available to all matching patients in its study.`);
      setDocumentPatientTarget(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not update document availability.');
    } finally {
      setDocumentPatientsSaving(false);
    }
  };

  const openConversation = async (patient: Patient) => {
    setSelectedPatient(patient);
    setConversation([]);
    setError('');
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/patients/${patient.id}/messages`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not load the conversation.');
      setConversation(data);
      const incomingIds = unreadMessages
        .filter((message) => message.patient_id === patient.id)
        .map((message) => message.id);
      if (incomingIds.length > 0) {
        const readResponse = await authorizedFetch(`${CORE_API_URL}/coordinator/patients/${patient.id}/messages/read`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message_ids: incomingIds }),
        });
        if (!readResponse.ok) {
          const readData = await readResponse.json();
          throw new Error(readData.detail ?? 'Could not mark messages as read.');
        }
        incomingIds.forEach((messageId) => locallyReadMessageIds.current.add(messageId));
        unreadRequestId.current += 1;
        setUnreadMessages((current) => current.filter((message) => !incomingIds.includes(message.id)));
        setNotificationToast((current) => (
          current && incomingIds.includes(current.id) ? null : current
        ));
      }
    } catch (conversationError) {
      setError(conversationError instanceof Error ? conversationError.message : 'Could not load the conversation.');
    }
  };

  const loadUnreadMessages = useCallback(async () => {
    if (!staff) return;
    const requestId = ++unreadRequestId.current;
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/messages/unread`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not check for new messages.');
      if (requestId !== unreadRequestId.current) return;
      const unread: CoordinatorUnreadMessage[] = data.filter(
        (message: CoordinatorUnreadMessage) => !locallyReadMessageIds.current.has(message.id),
      );
      if (initializedUnreadMessages.current) {
        const newMessage = unread.find((message) => !seenUnreadMessageIds.current.has(message.id));
        if (newMessage && toastEnabled) setNotificationToast(newMessage);
        const newSelectedPatientMessage = unread.find(
          (message) => message.patient_id === selectedPatient?.id && !seenUnreadMessageIds.current.has(message.id),
        );
        if (newSelectedPatientMessage && selectedPatient) {
          const conversationResponse = await authorizedFetch(
            `${CORE_API_URL}/coordinator/patients/${selectedPatient.id}/messages`,
          );
          const conversationData = await conversationResponse.json();
          if (!conversationResponse.ok) {
            throw new Error(conversationData.detail ?? 'Could not refresh the open conversation.');
          }
          setConversation(conversationData);
        }
      }
      unread.forEach((message) => seenUnreadMessageIds.current.add(message.id));
      initializedUnreadMessages.current = true;
      setUnreadMessages(unread);
    } catch (notificationError) {
      setError(notificationError instanceof Error ? notificationError.message : 'Could not check for new messages.');
    }
  }, [authorizedFetch, selectedPatient, staff, toastEnabled]);

  useEffect(() => {
    locallyReadMessageIds.current.clear();
    seenUnreadMessageIds.current.clear();
    unreadRequestId.current += 1;
    initializedUnreadMessages.current = false;
    if (!staff) setUnreadMessages([]);
  }, [staff?.id]);

  useEffect(() => {
    if (!staff) return;
    void loadUnreadMessages();
    const intervalId = window.setInterval(() => void loadUnreadMessages(), 2_000);
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadUnreadMessages();
    };
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadUnreadMessages, staff]);

  const sendCoordinatorReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedPatient) return;
    setUpdatingId(selectedPatient.id);
    setError('');
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/patients/${selectedPatient.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: replyDraft }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not send the reply.');
      setConversation((current) => [...current, data]);
      setReplyDraft('');
    } catch (replyError) {
      setError(replyError instanceof Error ? replyError.message : 'Could not send the reply.');
    } finally {
      setUpdatingId(null);
    }
  };

  const loadAppointments = async (patient: Patient) => {
    setAppointmentPatient(patient);
    setAppointments([]);
    setError('');
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator/patients/${patient.id}/appointments`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not load appointments.');
      setAppointments(data);
    } catch (appointmentError) {
      setError(appointmentError instanceof Error ? appointmentError.message : 'Could not load appointments.');
    }
  };

  const scheduleAppointment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!appointmentPatient) return;
    setUpdatingId(appointmentPatient.id);
    setError('');
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator/patients/${appointmentPatient.id}/appointments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: appointmentTitle,
            location: appointmentLocation || null,
            starts_at: new Date(appointmentTime).toISOString(),
          }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not schedule the appointment.');
      setAppointments((current) => [...current, data].sort(
        (left, right) => Date.parse(left.starts_at) - Date.parse(right.starts_at),
      ));
      setAppointmentTime('');
      setAppointmentTitle('Doctor appointment');
      setAppointmentLocation('');
    } catch (scheduleError) {
      setError(scheduleError instanceof Error ? scheduleError.message : 'Could not schedule the appointment.');
    } finally {
      setUpdatingId(null);
    }
  };

  const loadAdminData = useCallback(async () => {
    if (staff?.role !== 'admin') return;
    setError('');
    try {
      const [teamResponse, requestsResponse, activityResponse] = await Promise.all([
        authorizedFetch(`${CORE_API_URL}/coordinator-auth/team`),
        authorizedFetch(`${CORE_API_URL}/coordinator-auth/access-requests`),
        authorizedFetch(`${CORE_API_URL}/coordinator-auth/activity?limit=200`),
      ]);
      const teamData = await teamResponse.json();
      const requestsData = await requestsResponse.json();
      const activityData = await activityResponse.json();
      if (!teamResponse.ok) throw new Error(teamData.detail ?? 'Could not load staff accounts.');
      if (!requestsResponse.ok) throw new Error(requestsData.detail ?? 'Could not load access requests.');
      if (!activityResponse.ok) throw new Error(activityData.detail ?? 'Could not load staff activity.');
      setTeam(teamData);
      setAccessRequests(requestsData);
      setActivity(activityData);
    } catch (adminError) {
      setError(adminError instanceof Error ? adminError.message : 'Could not load administrator data.');
    }
  }, [authorizedFetch, staff]);

  useEffect(() => {
    if (staff?.role === 'admin' && (section === 'settings' || section === 'activity')) {
      void loadAdminData();
    }
  }, [loadAdminData, section, staff]);

  useEffect(() => {
    if (staff?.role !== 'admin' || section !== 'settings') return;
    const intervalId = window.setInterval(() => void loadAdminData(), 15_000);
    return () => window.clearInterval(intervalId);
  }, [loadAdminData, section, staff]);

  const decideAccessRequest = async (
    request: CoordinatorAccessRequest,
    decision: 'approve' | 'reject',
  ) => {
    setError('');
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator-auth/access-requests/${request.id}/decision`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not review this access request.');
      await loadAdminData();
    } catch (decisionError) {
      setError(decisionError instanceof Error ? decisionError.message : 'Could not review this access request.');
    }
  };

  const retryAccessRequestEmail = async (request: CoordinatorAccessRequest) => {
    setError('');
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator-auth/access-requests/${request.id}/notify`,
        { method: 'POST' },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not resend the admin notification.');
      await loadAdminData();
    } catch (notifyError) {
      setError(notifyError instanceof Error ? notifyError.message : 'Could not resend the admin notification.');
    }
  };

  const createCoordinator = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    try {
      const response = await authorizedFetch(`${CORE_API_URL}/coordinator-auth/team`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: newStaffName,
          email: newStaffEmail,
          password: newStaffPassword,
          role: newStaffRole,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not create the coordinator account.');
      setNewStaffName('');
      setNewStaffEmail('');
      setNewStaffPassword('');
      setNewStaffRole('coordinator');
      await loadAdminData();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'Could not create the coordinator account.');
    }
  };

  const toggleCoordinator = async (account: Coordinator) => {
    setError('');
    try {
      const response = await authorizedFetch(
        `${CORE_API_URL}/coordinator-auth/team/${account.id}?is_active=${!account.is_active}`,
        { method: 'PATCH' },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail ?? 'Could not update the staff account.');
      await loadAdminData();
    } catch (accountError) {
      setError(accountError instanceof Error ? accountError.message : 'Could not update the staff account.');
    }
  };

  if (authChecking) {
    return <main className="min-h-screen bg-slate-900 p-8 text-slate-200">Checking staff session...</main>;
  }

  if (!staff) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-900 p-5 text-slate-50">
        <section className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-800 p-7 shadow-xl">
          <p className="text-sm font-semibold uppercase tracking-[0.15em] text-cyan-300">Clinical Connect AI</p>
          <h1 className="mt-3 text-2xl font-bold">Coordinator sign in</h1>
          <p className="mt-2 text-sm text-slate-400">Use the staff account provided by your administrator.</p>
          {error && <p role="alert" className="mt-4 rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
          {accessRequestFeedback && <p role="status" className="mt-4 rounded-lg bg-green-950 p-3 text-sm text-green-200">{accessRequestFeedback}</p>}
          {!accessRequestOpen ? (
            <>
          <form onSubmit={signIn}>
          <label className="mt-5 block text-sm font-medium text-slate-300">
            Email
            <input autoComplete="username" className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-white" onChange={(event) => setLoginEmail(event.target.value)} required type="email" value={loginEmail} />
          </label>
          <label className="mt-4 block text-sm font-medium text-slate-300">
            Password
            <input autoComplete="current-password" className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-white" onChange={(event) => setLoginPassword(event.target.value)} required type="password" value={loginPassword} />
          </label>
          <button className="mt-5 w-full rounded-lg bg-cyan-700 px-4 py-2.5 font-semibold text-white hover:bg-cyan-600" type="submit">Sign in</button>
          <p className="mt-4 text-xs text-slate-500">If no admin account exists yet, configure the bootstrap admin in the local API environment settings.</p>
          </form>
              <button className="mt-4 w-full rounded-lg border border-slate-600 px-4 py-2.5 text-sm font-semibold text-cyan-200 hover:bg-slate-700" onClick={() => { setAccessRequestOpen(true); setError(''); }} type="button">
                Request coordinator access
              </button>
            </>
          ) : (
            <>
              <h2 className="mt-5 text-lg font-semibold">Request coordinator access</h2>
              <p className="mt-1 text-sm text-slate-400">An administrator must approve your request before you can sign in.</p>
              <form className="mt-4" onSubmit={submitAccessRequest}>
                <label className="mt-3 block text-sm font-medium text-slate-300">
                  Full name
                  <input autoComplete="name" className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-white" maxLength={255} onChange={(event) => setAccessRequestName(event.target.value)} required value={accessRequestName} />
                </label>
                <label className="mt-3 block text-sm font-medium text-slate-300">
                  Work email
                  <input autoComplete="email" className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-white" maxLength={255} onChange={(event) => setAccessRequestEmail(event.target.value)} required type="email" value={accessRequestEmail} />
                </label>
                <label className="mt-3 block text-sm font-medium text-slate-300">
                  Password
                  <input autoComplete="new-password" className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-white" minLength={12} onChange={(event) => setAccessRequestPassword(event.target.value)} required type="password" value={accessRequestPassword} />
                </label>
                <button className="mt-5 w-full rounded-lg bg-cyan-700 px-4 py-2.5 font-semibold text-white hover:bg-cyan-600" type="submit">Submit for admin approval</button>
              </form>
              <button className="mt-3 w-full rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold text-slate-300 hover:bg-slate-700" onClick={() => { setAccessRequestOpen(false); setError(''); }} type="button">
                Back to sign in
              </button>
            </>
          )}
        </section>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-900 p-5 text-slate-50 sm:p-8">
      <div className="mx-auto max-w-6xl rounded-2xl border border-slate-700 bg-slate-800 p-6 shadow-xl sm:p-8">
        <div className="flex flex-col gap-6 md:flex-row">
          <aside className="rounded-xl border border-slate-700 bg-slate-900 p-4 md:w-56 md:shrink-0">
            <p className="text-sm font-semibold uppercase tracking-[0.15em] text-cyan-300">Clinical Connect AI</p>
            <p className="mt-1 text-xs text-slate-400">Coordinator Workbench</p>
            <p className="mt-4 truncate text-xs font-medium text-slate-200" title={staff.email}>{staff.full_name}</p>
            <p className="text-[11px] uppercase tracking-wide text-cyan-300">{staff.role}</p>
            <nav aria-label="Coordinator workbench navigation" className="mt-5 grid gap-1">
              {([
                ['patients', 'Patients'],
                ['studies', 'Studies'],
                ['study-documents', 'Study documents'],
                ['coordinator-assistant', 'Coordinator AI'],
                ['notifications', 'Notifications'],
                ['settings', 'Settings'],
                ...(staff.role === 'admin' ? [['activity', 'Staff activity'] as const] : []),
                ['about', 'About'],
              ] as const).map(([value, label]) => (
                <button
                  aria-current={section === value ? 'page' : undefined}
                  className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-semibold ${
                    section === value ? 'bg-cyan-800 text-white' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                  key={value}
                  onClick={() => setSection(value)}
                  type="button"
                >
                  <span>{label}</span>
                  {value === 'notifications' && unreadMessages.length > 0 && (
                    <span className={`rounded-full px-2 py-0.5 text-xs ${
                      section === value ? 'bg-white text-cyan-900' : 'bg-cyan-900 text-cyan-100'
                    }`}>{unreadMessages.length}</span>
                  )}
                </button>
              ))}
            </nav>
            <button className="mt-4 w-full rounded-lg border border-slate-700 px-3 py-2 text-left text-sm text-slate-300 hover:bg-slate-800" onClick={signOut} type="button">
              Sign out
            </button>
          </aside>
          <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-cyan-300">Coordinator Workbench</p>
        <p className="mt-3 text-sm font-semibold text-slate-400">Clinical Connect AI</p>
        {section === 'patients' && (
          <>
        <h1 className="mt-3 text-3xl font-bold">Patients by study</h1>
        <p className="mt-1 text-sm text-slate-400">Select a study group to focus on its patients. Site is shown for each patient.</p>
        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <label className="block w-full sm:max-w-md">
            <span className="text-sm font-medium text-slate-300">Search patients</span>
            <input
              className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-white outline-none focus:border-cyan-400"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Name, email, study, site, or patient ID"
            />
          </label>
          <button
            className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold hover:bg-slate-700"
            onClick={() => void loadWorkbench()}
            type="button"
          >
            Refresh
          </button>
        </div>

        <section className="mt-5" aria-label="Patient study groups">
          <div className="flex flex-wrap gap-2">
            <button
              aria-pressed={selectedStudyId === null}
              className={`rounded-lg border px-3 py-2 text-sm font-semibold ${
                selectedStudyId === null ? 'border-cyan-500 bg-cyan-900 text-white' : 'border-slate-600 text-slate-300 hover:bg-slate-700'
              }`}
              onClick={() => setSelectedStudyId(null)}
              type="button"
            >
              All studies <span className="ml-1 text-xs opacity-80">({patients.length})</span>
            </button>
            {studyGroups.map(([studyId, count]) => (
              <button
                aria-pressed={selectedStudyId === studyId}
                className={`rounded-lg border px-3 py-2 text-sm font-semibold ${
                  selectedStudyId === studyId ? 'border-cyan-500 bg-cyan-900 text-white' : 'border-slate-600 text-slate-300 hover:bg-slate-700'
                }`}
                key={studyId}
                onClick={() => setSelectedStudyId(studyId)}
                type="button"
              >
                {studyId} <span className="ml-1 text-xs opacity-80">({count})</span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            Groups use the existing study ID. Trial enrollment status and assigned drug are not currently recorded; patient Active/Inactive indicates account status, not whether a trial is ongoing.
          </p>
        </section>

        {error && <p role="alert" className="mt-4 rounded-lg bg-red-950 p-3 text-red-200">{error}</p>}
        {notificationToast && (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-cyan-700 bg-cyan-950 p-3 text-sm text-cyan-100" role="status">
            <span>New message from {notificationToast.patient_given_name} {notificationToast.patient_family_name}.</span>
            <div className="flex shrink-0 gap-3">
              {patients.find((patient) => patient.id === notificationToast.patient_id) && (
                <button
                  className="font-semibold underline"
                  onClick={() => {
                    const patient = patients.find((item) => item.id === notificationToast.patient_id);
                    setNotificationToast(null);
                    if (patient) void openConversation(patient);
                  }}
                  type="button"
                >
                  Open message
                </button>
              )}
              <button className="font-semibold" onClick={() => setNotificationToast(null)} type="button" aria-label="Dismiss notification">
                Dismiss
              </button>
            </div>
          </div>
        )}
        <div className="mt-5 overflow-x-auto rounded-xl border border-slate-700">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-slate-900 text-slate-300">
              <tr>
                <th className="px-4 py-3">Patient</th>
                <th className="px-4 py-3">Study / site</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700">
              {loading ? (
                <tr><td className="px-4 py-5 text-slate-400" colSpan={4}>Loading patients...</td></tr>
              ) : visiblePatients.length === 0 ? (
                <tr><td className="px-4 py-5 text-slate-400" colSpan={4}>No patients found.</td></tr>
              ) : visiblePatients.map((patient) => (
                <tr key={patient.id} className="bg-slate-800">
                  <td className="px-4 py-3">
                    <p className="font-medium">{patient.given_name} {patient.family_name}</p>
                    <p className="mt-1 text-slate-400">{patient.external_id} · {patient.email}</p>
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    <span>{patient.study_id} / {patient.site_id}</span>
                    <span className="mt-1 block text-xs text-slate-400">
                      Protocol: {patient.protocol_id ?? 'unassigned'} · Drug: {patient.drug_id ?? 'unassigned'}
                    </span>
                    {patient.study_arm && <span className="mt-1 block text-xs text-slate-400">Arm: {patient.study_arm}</span>}
                  </td>
                  <td className="px-4 py-3">
                    <span className={patient.is_active ? 'text-green-300' : 'text-slate-400'}>
                      {patient.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="flex gap-2 px-4 py-3">
                    <button
                      className="rounded-md border border-cyan-700 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-950"
                      onClick={() => openPatientContext(patient)}
                      type="button"
                    >
                      Trial context
                    </button>
                    <button
                      className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-semibold hover:bg-slate-700"
                      onClick={() => void openConversation(patient)}
                      type="button"
                    >
                      Messages{unreadMessages.filter((message) => message.patient_id === patient.id).length > 0
                        ? ` (${unreadMessages.filter((message) => message.patient_id === patient.id).length})`
                        : ''}
                    </button>
                    <button
                      className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-semibold hover:bg-slate-700"
                      onClick={() => void loadAppointments(patient)}
                      type="button"
                    >
                      Appointments
                    </button>
                    <button
                      className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-semibold hover:bg-slate-700 disabled:opacity-50"
                      disabled={updatingId === patient.id}
                      onClick={() => void togglePatient(patient)}
                      type="button"
                    >
                      {updatingId === patient.id ? 'Saving...' : patient.is_active ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
          </>
        )}
        {section === 'studies' && (
          <section className="mt-5" aria-label="Study management">
            <h1 className="text-3xl font-bold">Studies</h1>
            <p className="mt-1 text-sm text-slate-400">Create and manage studies, then assign existing patients from either the study or patient record.</p>
            {error && <p role="alert" className="mt-4 rounded-lg bg-red-950 p-3 text-red-200">{error}</p>}
            {studyNotice && <p role="status" className="mt-4 rounded-lg bg-emerald-950 p-3 text-emerald-200">{studyNotice}</p>}
            <form className="mt-5 grid gap-4 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:grid-cols-2 sm:p-6" onSubmit={createStudy}>
              <h2 className="text-lg font-semibold sm:col-span-2">Create a study</h2>
              <label className="grid gap-1 text-sm font-medium text-slate-300">
                Study ID *
                <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} name="study_id" required />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-300">
                Study name *
                <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={255} name="name" required />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-300">
                Protocol ID
                <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} name="protocol_id" />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-300 sm:col-span-2">
                Description
                <textarea className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" name="description" rows={2} />
              </label>
              <button className="justify-self-start rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={studySaving} type="submit">
                {studySaving ? 'Saving...' : 'Create study'}
              </button>
            </form>
            <div className="mt-6 overflow-x-auto rounded-xl border border-slate-700">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead className="bg-slate-900 text-slate-300">
                  <tr>
                    <th className="px-4 py-3">Study</th>
                    <th className="px-4 py-3">Protocol</th>
                    <th className="px-4 py-3">Patients</th>
                    <th className="px-4 py-3">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700">
                  {studiesLoading ? (
                    <tr><td className="px-4 py-5 text-slate-400" colSpan={4}>Loading studies...</td></tr>
                  ) : studies.length === 0 ? (
                    <tr><td className="px-4 py-5 text-slate-400" colSpan={4}>No studies registered.</td></tr>
                  ) : studies.map((study) => (
                    <tr key={study.study_id}>
                      <td className="px-4 py-3">
                        <p className="font-medium">{study.name}</p>
                        <p className="mt-1 text-xs text-slate-400">{study.study_id}</p>
                        {study.description && <p className="mt-1 max-w-lg text-xs text-slate-400">{study.description}</p>}
                      </td>
                      <td className="px-4 py-3 text-slate-300">{study.protocol_id ?? '—'}</td>
                      <td className="px-4 py-3 text-slate-300">{patients.filter((patient) => patient.study_id === study.study_id).length}</td>
                      <td className="px-4 py-3">
                        <button className="rounded-md border border-cyan-700 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-950" onClick={() => openStudyManager(study)} type="button">
                          Manage study
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {section === 'coordinator-assistant' && (
          <section className="mt-5" aria-label="Coordinator AI chat">
            <h1 className="text-3xl font-bold">Coordinator AI support</h1>
            <p className="mt-1 text-sm text-slate-400">
              Ask about study procedures or evidence. The assistant checks approved documents for the selected study and searches trusted public medical and research sources.
            </p>
            <div className="mt-4 rounded-lg border border-amber-700/70 bg-amber-950/40 p-3 text-sm text-amber-100">
              Internal coordinator support only—not patient-specific medical advice or an emergency channel. The protocol and current approved study documents govern trial conduct; public sources cannot override them. Do not enter patient names, IDs, or other identifying health information: your question is sent to Tavily for public web search.
            </div>
            <div className="mt-4 grid gap-4 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:grid-cols-2">
              <label className="block text-sm font-medium text-slate-300">
                Study / trial *
                <select
                  className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white"
                  onChange={(event) => {
                    setAssistantStudyId(event.target.value);
                    setAssistantDrugId('');
                    setAssistantTurns([]);
                    setAssistantError('');
                  }}
                  value={assistantStudyId}
                >
                  <option value="">Select a study</option>
                  {studies.map((study) => (
                    <option key={study.study_id} value={study.study_id}>
                      {study.name} ({study.study_id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-sm font-medium text-slate-300">
                Drug scope
                <select
                  className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white"
                  disabled={!assistantStudyId}
                  onChange={(event) => {
                    setAssistantDrugId(event.target.value);
                    setAssistantTurns([]);
                    setAssistantError('');
                  }}
                  value={assistantDrugId}
                >
                  <option value="">All approved drugs in this study</option>
                  {[...new Set(
                    studyDocuments
                      .filter((document) => (
                        document.study_id === assistantStudyId
                        && document.document_status === 'approved'
                        && !document.patient_specific
                      ))
                      .map((document) => document.drug_id),
                  )].sort().map((drugId) => <option key={drugId} value={drugId}>{drugId}</option>)}
                </select>
              </label>
            </div>
            <div className="mt-4 flex min-h-72 flex-col gap-4 rounded-xl border border-slate-700 bg-slate-950 p-4">
              {assistantTurns.length === 0 && (
                <p className="m-auto max-w-lg text-center text-sm text-slate-400">
                  Select a study and ask a question. Example: “What does the approved protocol say about reporting a missed visit, and what do current regulator sources recommend?”
                </p>
              )}
              {assistantTurns.map((turn) => (
                <article
                  className={`max-w-3xl rounded-xl p-4 ${
                    turn.role === 'user' ? 'self-end bg-cyan-950 text-cyan-50' : 'self-start bg-slate-800 text-slate-100'
                  }`}
                  key={turn.id}
                >
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-cyan-300">
                    {turn.role === 'user' ? 'You' : 'Coordinator AI · internal support'}
                  </p>
                  <p className="whitespace-pre-wrap text-sm leading-6">{turn.content}</p>
                  {turn.role === 'assistant' && turn.document_sources.length > 0 && (
                    <div className="mt-4 border-t border-slate-600 pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">Approved study documents</p>
                      <ul className="mt-2 space-y-1 text-xs text-slate-300">
                        {turn.document_sources.map((source, index) => (
                          <li key={`${source.title}-${source.page}-${index}`}>
                            {source.title} · {source.document_type.replaceAll('_', ' ')} · version {source.version} · {source.drug_id} · page {source.page}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {turn.role === 'assistant' && turn.web_sources.length > 0 && (
                    <div className="mt-4 border-t border-slate-600 pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-300">Public web sources · verify before relying</p>
                      <ul className="mt-2 space-y-1 text-xs">
                        {turn.web_sources.map((source, index) => (
                          <li key={`${source.url}-${index}`}>
                            <a className="text-cyan-300 underline hover:text-cyan-200" href={source.url} rel="noreferrer" target="_blank">
                              {source.title}
                            </a>
                            {source.published_date && <span className="ml-1 text-slate-400">({source.published_date})</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {turn.role === 'assistant' && turn.document_sources.length === 0 && (
                    <p className="mt-3 text-xs text-amber-200">No directly relevant approved study-document pages were found for this question.</p>
                  )}
                  {turn.role === 'assistant' && turn.web_search_notice && (
                    <p className="mt-3 rounded-lg border border-amber-700 bg-amber-950/50 p-3 text-xs text-amber-100" role="status">
                      {turn.web_search_notice}
                    </p>
                  )}
                </article>
              ))}
              {assistantLoading && (
                <p className="self-start rounded-lg bg-slate-800 px-4 py-3 text-sm text-slate-300" role="status">
                  Reviewing approved documents and available trusted sources…
                </p>
              )}
              <div aria-live="polite" className="sr-only">{assistantError}</div>
            </div>
            {assistantError && (
              <p className="mt-3 rounded-lg border border-rose-800 bg-rose-950/50 p-3 text-sm text-rose-200" role="alert">
                {assistantError}
              </p>
            )}
            <form className="mt-3 flex flex-col gap-3 sm:flex-row" onSubmit={askCoordinatorAssistant}>
              <label className="sr-only" htmlFor="coordinator-assistant-question">Ask Coordinator AI</label>
              <textarea
                className="min-h-20 flex-1 rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white placeholder:text-slate-500"
                disabled={!assistantStudyId || assistantLoading}
                id="coordinator-assistant-question"
                maxLength={2000}
                onChange={(event) => setAssistantQuestion(event.target.value)}
                placeholder="Ask a study-support question (do not include patient identifiers)…"
                value={assistantQuestion}
              />
              <button
                className="rounded-lg bg-cyan-700 px-5 py-3 text-sm font-semibold text-white hover:bg-cyan-600 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!assistantStudyId || !assistantQuestion.trim() || assistantLoading}
                type="submit"
              >
                {assistantLoading ? 'Checking…' : 'Ask'}
              </button>
            </form>
            <p className="mt-2 text-xs text-slate-500">
              Web search is limited to clinicaltrials.gov, FDA, NIH / PubMed, CDC, EMA, and WHO. Public search results are supplemental and may be incomplete or out of date.
            </p>
          </section>
        )}
        {section === 'notifications' && (
          <section className="mt-5" aria-label="Notifications">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h1 className="text-3xl font-bold">Notifications</h1>
                <p className="mt-1 text-sm text-slate-400">Unread messages from patients. This list updates automatically while you’re signed in.</p>
              </div>
            </div>
            {unreadMessages.length === 0 ? (
              <p className="mt-5 rounded-lg bg-slate-900 p-4 text-sm text-slate-400">You’re all caught up.</p>
            ) : (
              <ul className="mt-4 divide-y divide-slate-700 rounded-xl border border-slate-700">
                {unreadMessages.map((message) => (
                  <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between" key={message.id}>
                    <div>
                      <p className="font-semibold">{message.patient_given_name} {message.patient_family_name}</p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-slate-300">{message.body}</p>
                      <time className="mt-2 block text-xs text-slate-400" dateTime={message.created_at}>{new Date(message.created_at).toLocaleString()}</time>
                    </div>
                    {patients.find((patient) => patient.id === message.patient_id) && (
                      <button
                        className="shrink-0 self-start rounded-lg bg-cyan-800 px-3 py-2 text-sm font-semibold text-white"
                        onClick={() => {
                          const patient = patients.find((item) => item.id === message.patient_id);
                          if (patient) void openConversation(patient);
                        }}
                        type="button"
                      >
                        Open conversation
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {section === 'study-documents' && (
          <section className="mt-5" aria-label="Study documents">
            <h1 className="text-3xl font-bold">Study documents</h1>
            <p className="mt-1 text-sm text-slate-400">Upload PDFs, map each file to its study/trial, protocol, and drug, then optionally restrict it to selected patients.</p>
            <form className="mt-5 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:p-6" onSubmit={uploadStudyDocument}>
              <h2 className="text-lg font-semibold">Add a document</h2>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <label className="block text-sm font-medium text-slate-300">
                  Study / trial ID *
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} name="study_id" required />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Drug ID / name *
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={128} name="drug_id" required />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Document type *
                  <select className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" defaultValue="" name="document_type" required>
                    <option disabled value="">Select a type</option>
                    {STUDY_DOCUMENT_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Version *
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} name="version" placeholder="e.g. 3.0" required />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Protocol ID
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} name="protocol_id" />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Site ID (optional)
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} name="site_id" />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Study arm (optional)
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={128} name="study_arm" />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Effective from
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" name="effective_from" type="date" />
                </label>
                <label className="block text-sm font-medium text-slate-300">
                  Effective to
                  <input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" name="effective_to" type="date" />
                </label>
                <label className="block text-sm font-medium text-slate-300 sm:col-span-2">
                  PDF file (20 MiB maximum) *
                  <input className="mt-1 block w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-sm text-white file:mr-3 file:rounded-md file:border-0 file:bg-cyan-900 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-cyan-100" accept="application/pdf,.pdf" name="file" required type="file" />
                </label>
              </div>
              <p className="mt-3 text-xs leading-5 text-slate-400">
                Uploads are stored privately and start as Pending review. They are not approved or used by the patient assistant.
              </p>
              {error && <p className="mt-3 rounded-lg bg-red-950 p-3 text-sm text-red-200" role="alert">{error}</p>}
              {studyDocumentNotice && <p className="mt-3 rounded-lg bg-emerald-950 p-3 text-sm text-emerald-200" role="status">{studyDocumentNotice}</p>}
              <button className="mt-4 rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-600 disabled:cursor-not-allowed disabled:opacity-60" disabled={studyDocumentUploading} type="submit">
                {studyDocumentUploading ? 'Uploading...' : 'Upload PDF'}
              </button>
            </form>
            <div className="mt-6">
              <h2 className="text-lg font-semibold">Study and drug document catalog</h2>
              <p className="mt-1 text-sm text-slate-400">Files are private to coordinator accounts and are listed with their study/trial and drug mapping.</p>
              <div className="mt-3 overflow-x-auto rounded-xl border border-slate-700">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead className="bg-slate-900 text-slate-300">
                    <tr>
                      <th className="px-4 py-3">Study / trial ID</th>
                      <th className="px-4 py-3">Drug ID / name</th>
                      <th className="px-4 py-3">Document type</th>
                      <th className="px-4 py-3">Status / version</th>
                      <th className="px-4 py-3">Effective dates</th>
                      <th className="px-4 py-3">File</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-700">
                    {studyDocumentsLoading ? (
                      <tr><td className="px-4 py-4 text-slate-400" colSpan={6}>Loading study documents...</td></tr>
                    ) : studyDocuments.length === 0 ? (
                      <tr><td className="px-4 py-4 text-slate-400" colSpan={6}>No study documents uploaded yet.</td></tr>
                    ) : studyDocuments.map((document) => (
                      <tr key={document.id}>
                        <td className="px-4 py-3">
                          <span>{document.study_id}</span>
                          {document.protocol_id && <span className="mt-1 block text-xs text-slate-400">Protocol {document.protocol_id}</span>}
                          {document.site_id && <span className="mt-1 block text-xs text-slate-400">Site {document.site_id}</span>}
                          {document.study_arm && <span className="mt-1 block text-xs text-slate-400">Arm {document.study_arm}</span>}
                        </td>
                        <td className="px-4 py-3">{document.drug_id}</td>
                        <td className="px-4 py-3">{STUDY_DOCUMENT_TYPES.find(([value]) => value === document.document_type)?.[1] ?? document.document_type}</td>
                        <td className="px-4 py-3">
                          <span className={document.document_status === 'approved' ? 'text-emerald-300' : 'text-amber-300'}>
                            {document.document_status === 'approved' ? 'Approved' : 'Pending review'}
                          </span>
                          <span className="mt-1 block text-xs text-slate-400">Version {document.version}</span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-300">
                          {document.effective_from ?? '—'} to {document.effective_to ?? '—'}
                        </td>
                        <td className="px-4 py-3">
                          <button className="text-sm font-semibold text-cyan-300 underline hover:text-cyan-100" onClick={() => void downloadStudyDocument(document)} type="button">
                            {document.original_filename}
                          </button>
                          <span className="mt-1 block text-xs text-slate-400">
                            {document.patient_specific ? 'Patient-specific access' : 'Available study-wide'}
                          </span>
                          <button
                            className="mt-2 block rounded-md border border-cyan-700 px-2 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-950"
                            onClick={() => void openDocumentPatients(document)}
                            type="button"
                          >
                            Map patients
                          </button>
                          {document.document_status === 'pending_review' && (
                            <button
                              className="mt-2 block rounded-md border border-emerald-700 px-2 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-950"
                              onClick={() => void approveStudyDocument(document)}
                              type="button"
                            >
                              Approve for patient answers
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Upload metadata records the study/trial, drug, document type, version, effective dates, and optional protocol/site/study arm. Documents remain study-wide until you restrict them to selected patients.
              </p>
            </div>
            <p className="mt-5 rounded-lg border border-amber-800 bg-amber-950 p-4 text-sm leading-6 text-amber-100">
              Only approved PDFs with a matching patient trial, protocol, assigned drug, site, study arm, and current effective dates can support an assistant answer. Patient-specific documents are available only to the patients explicitly mapped below that document. Pending documents are never used. Please confirm each patient’s assignments and review every PDF before approving it.
            </p>
          </section>
        )}
        {section === 'settings' && (
          <section className="mt-5" aria-label="Settings">
            <h1 className="text-3xl font-bold">Settings</h1>
            <p className="mt-1 text-sm text-slate-400">Choose how this browser shows new-message alerts.</p>
            {error && <p role="alert" className="mt-4 rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
            <label className="mt-5 flex items-start gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
              <input
                checked={toastEnabled}
                className="mt-1 h-4 w-4 accent-cyan-600"
                onChange={(event) => {
                  const enabled = event.target.checked;
                  setToastEnabled(enabled);
                  localStorage.setItem(TOAST_PREFERENCE_KEY, String(enabled));
                  if (!enabled) setNotificationToast(null);
                }}
                type="checkbox"
              />
              <span>
                <span className="block font-semibold">In-app message pop-ups</span>
                <span className="mt-1 block text-sm text-slate-400">Show a toast when a patient sends a new message. Unread counts and the Notifications page remain available when this is off.</span>
              </span>
            </label>
            {staff.role === 'admin' && (
              <div className="mt-8 border-t border-slate-700 pt-6">
                <h2 className="text-xl font-semibold">Coordinator access requests</h2>
                <p className="mt-1 text-sm text-slate-400">Reviewing a request activates the applicant’s account. Pending requests refresh automatically.</p>
                <ul className="mt-4 divide-y divide-slate-700 rounded-xl border border-slate-700">
                  {accessRequests.map((request) => (
                    <li className="p-4" key={request.id}>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <p className="font-semibold">{request.full_name}</p>
                          <p className="mt-1 text-sm text-slate-400">{request.email}</p>
                          <p className="mt-1 text-xs text-slate-500">Requested {new Date(request.created_at).toLocaleString()}</p>
                          <p className={`mt-2 text-xs ${request.notification_status === 'sent' ? 'text-green-300' : 'text-amber-300'}`}>
                            Admin email: {request.notification_status === 'sent'
                              ? 'Sent'
                              : request.notification_status === 'failed'
                                ? `Failed${request.notification_error ? ` — ${request.notification_error}` : ''}`
                                : request.notification_status === 'not_configured'
                                  ? 'SMTP or admin email is not configured'
                                  : 'Pending'}
                          </p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          {request.notification_status !== 'sent' && (
                            <button className="rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold hover:bg-slate-800" onClick={() => void retryAccessRequestEmail(request)} type="button">
                              Retry email
                            </button>
                          )}
                          <button className="rounded-lg bg-green-800 px-3 py-2 text-sm font-semibold text-white hover:bg-green-700" onClick={() => void decideAccessRequest(request, 'approve')} type="button">
                            Approve
                          </button>
                          <button className="rounded-lg border border-red-800 px-3 py-2 text-sm font-semibold text-red-200 hover:bg-red-950" onClick={() => void decideAccessRequest(request, 'reject')} type="button">
                            Reject
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                  {accessRequests.length === 0 && <li className="p-4 text-sm text-slate-400">No pending coordinator access requests.</li>}
                </ul>
              </div>
            )}
            {staff.role === 'admin' && (
              <div className="mt-8 border-t border-slate-700 pt-6">
                <h2 className="text-xl font-semibold">Staff accounts</h2>
                <p className="mt-1 text-sm text-slate-400">Create coordinator accounts and disable access when needed. New staff passwords must be at least 12 characters.</p>
                <form className="mt-4 grid gap-3 rounded-xl border border-slate-700 bg-slate-900 p-4 sm:grid-cols-2" onSubmit={createCoordinator}>
                  <label className="grid gap-1 text-sm text-slate-300">
                    Full name
                    <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={255} onChange={(event) => setNewStaffName(event.target.value)} required value={newStaffName} />
                  </label>
                  <label className="grid gap-1 text-sm text-slate-300">
                    Email
                    <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={255} onChange={(event) => setNewStaffEmail(event.target.value)} required type="email" value={newStaffEmail} />
                  </label>
                  <label className="grid gap-1 text-sm text-slate-300">
                    Role
                    <select className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" onChange={(event) => setNewStaffRole(event.target.value === 'admin' ? 'admin' : 'coordinator')} value={newStaffRole}>
                      <option value="coordinator">Coordinator</option>
                      <option value="admin">Admin</option>
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm text-slate-300 sm:col-span-2">
                    Temporary password
                    <input autoComplete="new-password" className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" minLength={12} onChange={(event) => setNewStaffPassword(event.target.value)} required type="password" value={newStaffPassword} />
                  </label>
                  <button className="justify-self-start rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white" type="submit">Create coordinator</button>
                </form>
                <ul className="mt-4 divide-y divide-slate-700 rounded-xl border border-slate-700">
                  {team.map((account) => (
                    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" key={account.id}>
                      <div>
                        <p className="font-semibold">{account.full_name} <span className="ml-1 text-xs uppercase text-cyan-300">{account.role}</span></p>
                        <p className="mt-1 text-sm text-slate-400">{account.email} · {account.is_active ? 'Active' : 'Disabled'}</p>
                        <p className="mt-1 text-xs text-slate-500">Last sign-in: {account.last_login_at ? new Date(account.last_login_at).toLocaleString() : 'Never'}</p>
                      </div>
                      {account.role !== 'admin' && (
                        <button className="self-start rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold hover:bg-slate-800" onClick={() => void toggleCoordinator(account)} type="button">
                          {account.is_active ? 'Disable access' : 'Enable access'}
                        </button>
                      )}
                    </li>
                  ))}
                  {team.length === 0 && <li className="p-4 text-sm text-slate-400">No staff accounts loaded.</li>}
                </ul>
              </div>
            )}
          </section>
        )}
        {section === 'activity' && staff.role === 'admin' && (
          <section className="mt-5" aria-label="Staff activity audit">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h1 className="text-3xl font-bold">Staff activity</h1>
                <p className="mt-1 text-sm text-slate-400">Recent sign-ins, failed sign-in attempts, sign-outs, and patient messages read by each staff account.</p>
              </div>
              <button className="rounded-lg border border-slate-600 px-3 py-2 text-sm font-semibold hover:bg-slate-700" onClick={() => void loadAdminData()} type="button">Refresh</button>
            </div>
            {error && <p role="alert" className="mt-4 rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
            <div className="mt-4 overflow-x-auto rounded-xl border border-slate-700">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="bg-slate-900 text-slate-300">
                  <tr><th className="px-4 py-3">When</th><th className="px-4 py-3">Staff</th><th className="px-4 py-3">Activity</th><th className="px-4 py-3">Message / patient</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-700">
                  {activity.map((event) => (
                    <tr key={event.id}>
                      <td className="px-4 py-3 text-slate-300">{new Date(event.created_at).toLocaleString()}</td>
                      <td className="px-4 py-3">{event.full_name ?? 'Unknown account'}<span className="block text-xs text-slate-400">{event.email ?? ''}</span></td>
                      <td className="px-4 py-3">{event.event_type === 'message_read' ? 'Read patient message' : event.event_type.replace('_', ' ')}</td>
                      <td className="px-4 py-3 text-xs text-slate-400">{event.message_id ?? '—'}{event.patient_id ? <span className="block">Patient: {event.patient_id}</span> : ''}</td>
                    </tr>
                  ))}
                  {activity.length === 0 && <tr><td className="px-4 py-4 text-slate-400" colSpan={4}>No staff activity recorded yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {section === 'about' && (
          <section className="mt-5" aria-label="About Clinical Connect AI">
            <h1 className="text-3xl font-bold">About</h1>
            <p className="mt-3 text-slate-300">Clinical Connect AI is a synthetic-data demonstration workbench for managing patient records, messages, and appointments.</p>
            <p className="mt-3 rounded-lg bg-amber-950 p-4 text-sm text-amber-100">Demonstration only. Do not use real patient information. Coordinator access is not production-secured.</p>
          </section>
        )}
        {studyManageTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
            <section
              aria-label={`Manage study ${studyManageTarget.name}`}
              aria-modal="true"
              className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
              role="dialog"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold">{studyManageTarget.name}</h2>
                  <p className="mt-1 text-sm text-slate-400">{studyManageTarget.study_id} · Manage study details and patient assignments.</p>
                </div>
                <button className="rounded border border-slate-600 px-3 py-1 text-sm hover:bg-slate-800" onClick={() => setStudyManageTarget(null)} type="button">
                  Close
                </button>
              </div>
              {error && <p role="alert" className="mt-4 rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
              <form className="mt-5 grid gap-3 rounded-lg border border-slate-700 p-4 sm:grid-cols-2" onSubmit={saveStudyDetails}>
                <h3 className="font-semibold sm:col-span-2">Study details</h3>
                <label className="grid gap-1 text-sm text-slate-300">
                  Study name
                  <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={255} onChange={(event) => setStudyDetailsDraft((draft) => ({ ...draft, name: event.target.value }))} required value={studyDetailsDraft.name} />
                </label>
                <label className="grid gap-1 text-sm text-slate-300">
                  Protocol ID
                  <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={64} onChange={(event) => setStudyDetailsDraft((draft) => ({ ...draft, protocol_id: event.target.value }))} value={studyDetailsDraft.protocol_id} />
                </label>
                <label className="grid gap-1 text-sm text-slate-300 sm:col-span-2">
                  Description
                  <textarea className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" onChange={(event) => setStudyDetailsDraft((draft) => ({ ...draft, description: event.target.value }))} rows={2} value={studyDetailsDraft.description} />
                </label>
                <button className="justify-self-start rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold hover:bg-slate-800 disabled:opacity-60" disabled={studySaving} type="submit">
                  {studySaving ? 'Saving...' : 'Save study details'}
                </button>
              </form>
              <form className="mt-5 grid gap-3 rounded-lg border border-slate-700 p-4 sm:grid-cols-2" onSubmit={assignPatientToStudy}>
                <h3 className="font-semibold sm:col-span-2">Add or move a patient to this study</h3>
                <label className="grid gap-1 text-sm text-slate-300 sm:col-span-2">
                  Patient
                  <select
                    className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white"
                    onChange={(event) => {
                      const patient = patients.find((item) => item.id === event.target.value);
                      setPatientAssignmentDraft({
                        patient_id: event.target.value,
                        protocol_id: patient?.protocol_id ?? studyManageTarget.protocol_id ?? '',
                        drug_id: patient?.drug_id ?? '',
                        study_arm: patient?.study_arm ?? '',
                        site_id: patient?.site_id ?? '',
                      });
                    }}
                    required
                    value={patientAssignmentDraft.patient_id}
                  >
                    <option value="">Select a patient</option>
                    {patients.map((patient) => (
                      <option key={patient.id} value={patient.id}>
                        {patient.given_name} {patient.family_name} · {patient.external_id} · current study: {patient.study_id}
                      </option>
                    ))}
                  </select>
                </label>
                {patientAssignmentDraft.patient_id
                  && patients.find((patient) => patient.id === patientAssignmentDraft.patient_id)?.study_id !== studyManageTarget.study_id && (
                  <p className="text-sm text-amber-200 sm:col-span-2">
                    This will move the patient from their current study. Each patient can be assigned to one study at a time.
                  </p>
                )}
                {([
                  ['protocol_id', 'Protocol ID'],
                  ['drug_id', 'Assigned drug ID'],
                  ['study_arm', 'Study arm'],
                  ['site_id', 'Site ID *'],
                ] as const).map(([field, label]) => (
                  <label className="grid gap-1 text-sm text-slate-300" key={field}>
                    {label}
                    <input
                      className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white"
                      maxLength={field === 'drug_id' || field === 'study_arm' ? 128 : 64}
                      onChange={(event) => setPatientAssignmentDraft((draft) => ({ ...draft, [field]: event.target.value }))}
                      required={field === 'site_id'}
                      value={patientAssignmentDraft[field]}
                    />
                  </label>
                ))}
                <button className="justify-self-start rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={studySaving || !patientAssignmentDraft.patient_id} type="submit">
                  {studySaving ? 'Saving...' : 'Assign patient'}
                </button>
              </form>
              <div className="mt-5">
                <h3 className="font-semibold">Patients in this study</h3>
                <ul className="mt-2 divide-y divide-slate-700 rounded-lg border border-slate-700">
                  {patients.filter((patient) => patient.study_id === studyManageTarget.study_id).map((patient) => (
                    <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" key={patient.id}>
                      <div>
                        <p className="text-sm font-medium">{patient.given_name} {patient.family_name}</p>
                        <p className="text-xs text-slate-400">{patient.external_id} · {patient.site_id} · {patient.email}</p>
                      </div>
                      <button
                        className="self-start rounded-md border border-slate-600 px-3 py-1.5 text-xs font-semibold hover:bg-slate-800"
                        onClick={() => openPatientContext(patient)}
                        type="button"
                      >
                        Change assignment
                      </button>
                    </li>
                  ))}
                  {patients.every((patient) => patient.study_id !== studyManageTarget.study_id) && (
                    <li className="p-3 text-sm text-slate-400">No patients are currently assigned.</li>
                  )}
                </ul>
              </div>
            </section>
          </div>
        )}
        {patientContextTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
            <section
              aria-label={`Trial context for ${patientContextTarget.given_name} ${patientContextTarget.family_name}`}
              aria-modal="true"
              className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
              role="dialog"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-semibold">Patient trial context</h2>
                  <p className="mt-1 text-sm text-slate-400">
                    These assignments control which approved trial documents can be used for this patient.
                  </p>
                </div>
                <button
                  className="rounded border border-slate-600 px-3 py-1 text-sm hover:bg-slate-800"
                  onClick={() => setPatientContextTarget(null)}
                  type="button"
                >
                  Close
                </button>
              </div>
              <form className="mt-5 grid gap-4 sm:grid-cols-2" onSubmit={savePatientContext}>
                {([
                  ['study_id', 'Trial / study ID *'],
                  ['protocol_id', 'Protocol ID'],
                  ['drug_id', 'Assigned drug ID *'],
                  ['study_arm', 'Study arm'],
                  ['site_id', 'Site ID *'],
                ] as const).map(([field, label]) => (
                  <label className="block text-sm font-medium text-slate-300" key={field}>
                    {label}
                    {field === 'study_id' ? (
                      <select
                        className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white"
                        onChange={(event) => setPatientContextDraft((current) => ({ ...current, study_id: event.target.value }))}
                        required
                        value={patientContextDraft.study_id}
                      >
                        {!studies.some((study) => study.study_id === patientContextDraft.study_id) && (
                          <option value={patientContextDraft.study_id}>{patientContextDraft.study_id}</option>
                        )}
                        {studies.map((study) => (
                          <option key={study.study_id} value={study.study_id}>{study.name} ({study.study_id})</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white"
                        maxLength={field === 'drug_id' ? 128 : field === 'study_arm' ? 128 : 64}
                        onChange={(event) => setPatientContextDraft((current) => ({
                          ...current,
                          [field]: event.target.value,
                        }))}
                        required={field === 'drug_id' || field === 'site_id'}
                        value={patientContextDraft[field]}
                      />
                    )}
                  </label>
                ))}
                {error && <p className="rounded-lg bg-red-950 p-3 text-sm text-red-200 sm:col-span-2" role="alert">{error}</p>}
                <div className="flex justify-end gap-2 sm:col-span-2">
                  <button
                    className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold hover:bg-slate-800"
                    onClick={() => setPatientContextTarget(null)}
                    type="button"
                  >
                    Cancel
                  </button>
                  <button
                    className="rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    disabled={savingPatientContext}
                    type="submit"
                  >
                    {savingPatientContext ? 'Saving...' : 'Save trial context'}
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}
        {selectedPatient && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
            <section
              className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-4 shadow-2xl"
              aria-label={`Conversation with ${selectedPatient.given_name} ${selectedPatient.family_name}`}
              aria-modal="true"
              role="dialog"
            >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">Conversation with {selectedPatient.given_name} {selectedPatient.family_name}</h2>
                <p className="mt-1 text-sm text-slate-400">{selectedPatient.external_id} · {selectedPatient.email}</p>
              </div>
              <button className="rounded border border-slate-600 px-3 py-1 text-sm hover:bg-slate-800" onClick={() => setSelectedPatient(null)} type="button">
                Close
              </button>
            </div>
            <div ref={conversationScrollRef} className="mt-4 max-h-72 space-y-3 overflow-y-auto rounded-lg bg-slate-800 p-3" aria-live="polite">
              {conversation.length === 0 ? (
                <p className="text-sm text-slate-400">No messages yet.</p>
              ) : conversation.map((message) => (
                <article className={`max-w-[90%] rounded-lg p-3 ${message.sender === 'coordinator' ? 'ml-auto bg-cyan-950' : 'bg-slate-700'}`} key={message.id}>
                  <p className="mb-1 text-xs font-semibold text-slate-300">
                    {message.sender === 'coordinator'
                      ? 'Coordinator'
                      : message.sender === 'assistant'
                      ? 'Study-material draft · coordinator review required'
                      : 'Patient'}
                  </p>
                  <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
                  {message.sender === 'assistant' && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-600 pt-3">
                      <p className="text-xs text-amber-200">Not sent to the patient. Review and edit before sending.</p>
                      <button
                        className="rounded border border-cyan-500 px-2.5 py-1.5 text-xs font-semibold text-cyan-100 hover:bg-cyan-950"
                        onClick={() => setReplyDraft(message.body)}
                        type="button"
                      >
                        Use draft in reply
                      </button>
                    </div>
                  )}
                  <time className="mt-2 block text-right text-[11px] text-slate-400" dateTime={message.created_at}>{new Date(message.created_at).toLocaleString()}</time>
                </article>
              ))}
            </div>
            <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={sendCoordinatorReply}>
              <label className="flex-1">
                <span className="sr-only">Reply to patient</span>
                <textarea className="min-h-16 w-full rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-sm text-white" maxLength={4000} onChange={(event) => setReplyDraft(event.target.value)} required value={replyDraft} />
              </label>
              <button className="self-end rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={updatingId === selectedPatient.id} type="submit">
                {updatingId === selectedPatient.id ? 'Sending...' : 'Send reply'}
              </button>
            </form>
            </section>
          </div>
        )}
        {appointmentPatient && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
            <section
              className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-4 shadow-2xl"
              aria-label={`Appointments for ${appointmentPatient.given_name} ${appointmentPatient.family_name}`}
              aria-modal="true"
              role="dialog"
            >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">Appointments for {appointmentPatient.given_name} {appointmentPatient.family_name}</h2>
                <p className="mt-1 text-sm text-slate-400">Times use your browser’s local timezone. The patient receives a confirmation email and, when scheduled at least 24 hours ahead, a reminder email one day before. In-portal reminders are also created 48 and 24 hours before.</p>
              </div>
              <button className="rounded border border-slate-600 px-3 py-1 text-sm hover:bg-slate-800" onClick={() => setAppointmentPatient(null)} type="button">
                Close
              </button>
            </div>
            <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={scheduleAppointment}>
              <label className="grid gap-1 text-sm font-medium text-slate-300">
                Appointment title
                <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={160} onChange={(event) => setAppointmentTitle(event.target.value)} required value={appointmentTitle} />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-300">
                Date and time
                <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" onChange={(event) => setAppointmentTime(event.target.value)} required type="datetime-local" value={appointmentTime} />
              </label>
              <label className="grid gap-1 text-sm font-medium text-slate-300 sm:col-span-2">
                Location (optional)
                <input className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-white" maxLength={255} onChange={(event) => setAppointmentLocation(event.target.value)} value={appointmentLocation} />
              </label>
              <button className="justify-self-start rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60" disabled={updatingId === appointmentPatient.id} type="submit">
                {updatingId === appointmentPatient.id ? 'Scheduling...' : 'Schedule appointment'}
              </button>
            </form>
            <ul className="mt-4 divide-y divide-slate-700">
              {appointments.map((appointment) => (
                <li className="py-3" key={appointment.id}>
                  <p className="font-medium">{appointment.title}</p>
                  <p className="mt-1 text-sm text-slate-400">{new Date(appointment.starts_at).toLocaleString()}{appointment.location ? ` · ${appointment.location}` : ''}</p>
                  <ul className="mt-2 space-y-1 text-xs text-slate-400">
                    {appointment.email_deliveries.map((delivery) => (
                      <li key={delivery.id}>
                        {delivery.email_type === 'confirmation' ? 'Confirmation' : '24-hour reminder'} email: {' '}
                        {delivery.status === 'sent' && delivery.sent_at
                          ? `Sent ${new Date(delivery.sent_at).toLocaleString()}`
                          : delivery.status === 'pending' && !delivery.smtp_configured
                            ? 'Queued — SMTP needs to be configured'
                            : delivery.status === 'pending'
                              ? `Queued${delivery.attempts ? ` (attempt ${delivery.attempts}; retry scheduled)` : ''}`
                              : delivery.status === 'sending'
                                ? 'Sending'
                                : delivery.status === 'failed'
                                  ? `Failed after ${delivery.attempts} attempts${delivery.last_error ? `: ${delivery.last_error}` : ''}`
                                  : 'Queued'}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
              {appointments.length === 0 && <li className="py-3 text-sm text-slate-400">No upcoming appointments.</li>}
            </ul>
            </section>
          </div>
        )}
        {documentPatientTarget && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="presentation">
            <section
              aria-labelledby="document-patient-title"
              aria-modal="true"
              className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl"
              role="dialog"
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold" id="document-patient-title">Map document to patients</h2>
                  <p className="mt-1 text-sm text-slate-400">{documentPatientTarget.original_filename}</p>
                  <p className="mt-2 text-sm text-slate-300">
                    {documentPatientTarget.patient_specific
                      ? 'This document is restricted to its selected patients.'
                      : 'This document is currently available to all patients matching its study and drug.'}
                  </p>
                </div>
                <button
                  aria-label="Close patient mapping"
                  className="rounded-md border border-slate-600 px-3 py-1 text-sm hover:bg-slate-800"
                  onClick={() => setDocumentPatientTarget(null)}
                  type="button"
                >
                  Close
                </button>
              </div>
              {error && <p className="mt-4 rounded-lg bg-red-950 p-3 text-sm text-red-200" role="alert">{error}</p>}
              {documentPatientsLoading ? (
                <p className="mt-5 text-sm text-slate-400">Loading current assignments...</p>
              ) : (
                <>
                  <p className="mt-4 text-sm text-slate-400">
                    Select one or more patients whose study and document scope match. General-reference documents can also be mapped to patients without an assigned drug. Saving restricts access to the selected patients.
                  </p>
                  <ul className="mt-3 max-h-80 divide-y divide-slate-700 overflow-y-auto rounded-lg border border-slate-700">
                    {documentAssignablePatients.map((patient) => (
                      <li className="p-3" key={patient.id}>
                        <label className="flex items-start gap-3">
                          <input
                            checked={documentPatientIds.includes(patient.id)}
                            className="mt-1 h-4 w-4 accent-cyan-600"
                            onChange={(event) => setDocumentPatientIds((current) => (
                              event.target.checked
                                ? [...current, patient.id]
                                : current.filter((id) => id !== patient.id)
                            ))}
                            type="checkbox"
                          />
                          <span>
                            <span className="block font-medium">{patient.given_name} {patient.family_name} <span className="text-xs text-slate-400">({patient.external_id})</span></span>
                            <span className="mt-1 block text-xs text-slate-400">
                              {patient.study_id} · {patient.drug_id ?? 'No drug'} · {patient.site_id}
                            </span>
                          </span>
                        </label>
                      </li>
                    ))}
                    {documentAssignablePatients.length === 0 && (
                      <li className="p-4 text-sm text-slate-400">No patients currently match this document’s study and context.</li>
                    )}
                  </ul>
                  <p className="mt-2 text-xs text-slate-500">
                    {documentPatientIds.length} patient{documentPatientIds.length === 1 ? '' : 's'} selected.
                    {documentPatients.length > 0 && ` Currently mapped: ${documentPatients.map((patient) => `${patient.given_name} ${patient.family_name}`).join(', ')}.`}
                  </p>
                </>
              )}
              <div className="mt-5 flex flex-wrap justify-end gap-2">
                {documentPatientTarget.patient_specific && (
                  <button
                    className="mr-auto rounded-lg border border-amber-700 px-4 py-2 text-sm font-semibold text-amber-200 hover:bg-amber-950 disabled:opacity-60"
                    disabled={documentPatientsSaving || documentPatientsLoading}
                    onClick={() => void makeDocumentStudyWide()}
                    type="button"
                  >
                    Make study-wide
                  </button>
                )}
                <button
                  className="rounded-lg border border-slate-600 px-4 py-2 text-sm font-semibold hover:bg-slate-800"
                  onClick={() => setDocumentPatientTarget(null)}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="rounded-lg bg-cyan-700 px-4 py-2 text-sm font-semibold text-white hover:bg-cyan-600 disabled:cursor-not-allowed disabled:opacity-60"
                  disabled={documentPatientsSaving || documentPatientsLoading || documentPatientIds.length === 0}
                  onClick={() => void saveDocumentPatients()}
                  type="button"
                >
                  {documentPatientsSaving ? 'Saving...' : 'Restrict to selected patients'}
                </button>
              </div>
            </section>
          </div>
        )}
        <p className="mt-5 text-xs text-slate-400">Synthetic demonstration records only. Do not use real patient data.</p>
          </div>
        </div>
      </div>
    </main>
  );
}
