import type { DocumentSection } from '../db/schema.ts';
import type { NavTab } from '../shared/sampleWorkspace.ts';

export interface NavigationState {
  mainTab: NavTab;
  courses: {
    subjectId: number | null;
    unassigned: boolean;
    section: DocumentSection;
  };
  tutor: {
    subjectId: number | null;
    sessionId: number | null;
  };
}

export interface NavigationSubjectRef {
  id: number;
}

export interface NavigationSessionRef {
  id: number;
  subjectId: number | null;
  status?: string;
  sessionNumber?: number;
}

export interface NavigationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const NAV_TABS: readonly NavTab[] = [
  'home',
  'courses',
  'tutor',
  'practice',
  'progress',
  'settings',
];

export function navigationStorageKey(ownerId: string): string {
  return `duckely:navigation:v1:${encodeURIComponent(ownerId)}`;
}

export function defaultNavigationState(): NavigationState {
  return {
    mainTab: 'home',
    courses: { subjectId: null, unassigned: false, section: 'lessons' },
    tutor: { subjectId: null, sessionId: null },
  };
}

function validId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function readNavigationState(storage: NavigationStorage, ownerId: string): NavigationState {
  try {
    const raw =
      storage.getItem(navigationStorageKey(ownerId)) ??
      storage.getItem(`duckely-courses-nav:${ownerId}`);
    if (!raw) return defaultNavigationState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultNavigationState();
    }

    const value = parsed as Record<string, unknown>;
    // Migrate the prior Courses-only storage record without dropping its selection.
    if (!('courses' in value)) {
      return {
        ...defaultNavigationState(),
        courses: {
          subjectId: validId(value.subjectId),
          unassigned: value.unassigned === true,
          section: value.section === 'exercises' ? 'exercises' : 'lessons',
        },
      };
    }
    const courses = value.courses && typeof value.courses === 'object'
      ? (value.courses as Record<string, unknown>)
      : {};
    const tutor = value.tutor && typeof value.tutor === 'object'
      ? (value.tutor as Record<string, unknown>)
      : {};

    return {
      mainTab: NAV_TABS.includes(value.mainTab as NavTab) ? (value.mainTab as NavTab) : 'home',
      courses: {
        subjectId: validId(courses.subjectId),
        unassigned: courses.unassigned === true,
        section: courses.section === 'exercises' ? 'exercises' : 'lessons',
      },
      tutor: {
        subjectId: validId(tutor.subjectId),
        sessionId: validId(tutor.sessionId),
      },
    };
  } catch {
    return defaultNavigationState();
  }
}

export function writeNavigationState(
  storage: NavigationStorage,
  ownerId: string,
  state: NavigationState,
): void {
  try {
    storage.setItem(navigationStorageKey(ownerId), JSON.stringify(state));
  } catch {
    // Navigation persistence is best-effort when storage is unavailable or full.
  }
}

function preferredSession(sessions: NavigationSessionRef[], subjectId: number): number | null {
  const matching = sessions
    .filter((session) => session.subjectId === subjectId)
    .sort((a, b) => {
      const activeOrder = Number(a.status === 'archived') - Number(b.status === 'archived');
      return activeOrder || (b.sessionNumber ?? 0) - (a.sessionNumber ?? 0) || b.id - a.id;
    });
  return matching[0]?.id ?? null;
}

/** Reconcile saved IDs only after a user's workspace has loaded. */
export function reconcileNavigationState(
  state: NavigationState,
  subjects: NavigationSubjectRef[],
  sessions: NavigationSessionRef[],
): NavigationState {
  const subjectIds = new Set(subjects.map((subject) => subject.id));
  const coursesSubjectId = state.courses.subjectId;
  const courses = state.courses.unassigned
    ? { subjectId: null, unassigned: true, section: state.courses.section }
    : {
        subjectId:
          coursesSubjectId !== null && subjectIds.has(coursesSubjectId)
            ? coursesSubjectId
            : coursesSubjectId === null
              ? null
              : subjects[0]?.id ?? null,
        unassigned: false,
        section: state.courses.section,
      };

  const tutorSubjectId =
    state.tutor.subjectId === null || subjectIds.has(state.tutor.subjectId)
      ? state.tutor.subjectId
      : subjects[0]?.id ?? null;
  const sessionIds = new Set(
    sessions
      .filter((session) => session.subjectId === tutorSubjectId)
      .map((session) => session.id),
  );
  const tutorSessionId =
    tutorSubjectId === null
      ? null
      : state.tutor.sessionId !== null && sessionIds.has(state.tutor.sessionId)
        ? state.tutor.sessionId
        : preferredSession(sessions, tutorSubjectId);

  return {
    mainTab: NAV_TABS.includes(state.mainTab) ? state.mainTab : 'home',
    courses,
    tutor: { subjectId: tutorSubjectId, sessionId: tutorSessionId },
  };
}
