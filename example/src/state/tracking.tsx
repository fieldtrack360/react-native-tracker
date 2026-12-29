import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Alert, AppState, Linking } from 'react-native';
import Share from 'react-native-share';
import Tracker, {
  TrackerSync,
  onBatteryThreshold,
  onPoints,
  onProviderStateChange,
  onStateChange,
  onTrackerEvent,
  type AccuracyAuthorization,
  type BatteryInfo,
  type DeviceSensors,
  type LocationPowerSaveMode,
  type MotionAuthorization,
  type MotionState,
  type PermissionTier,
  type ProviderState,
  type TrackerEvent,
  type TrackerResult,
  type TrackFix,
  type SyncConfig,
  type TrackSession,
} from '@fieldtrack360/react-native-tracker';
import DeviceInfo from 'react-native-device-info';
import { createMMKV } from 'react-native-mmkv';
import { TRACKER_LICENSE } from '@env';
import { CaptureLog } from './captureLog';

// The app's core state: the SDK's event stream on one side, the five tabs on the other — the port
// of SampleApp/Core/AppState/TrackingViewModel.swift.
//
// It owns three things nothing else may own — the event subscription, the resolved session and the
// capture log — because all three have to be single. Two subscriptions would double every line in
// the log; two session resolutions would let Track and Decisions describe different runs, which is
// the exact failure the shared SessionPicker exists to prevent. A React context is how "one owner,
// read by every tab" is spelled here; the iOS sample says it with one `@State` in `RootView`.

// MARK: - ViewState

/// Screen state, for every screen in this app.
///
/// Four cases rather than a boolean and an optional error, because "loaded with nothing in it" and
/// "never asked" are different facts and the Decisions tab has to tell them apart: NO DECISIONS
/// RECORDED and ALL N HIDDEN BY THE FILTERS mean opposite things.
export type ViewState<T> =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'loaded'; value: T }
  | { kind: 'failed'; message: string };

// MARK: - TrackingSnapshot

/// Everything the status card shows, resolved once so the five tabs cannot disagree about it.
export type TrackingSnapshot = {
  isReady: boolean;
  isTracking: boolean;
  motionState: MotionState;
  detectedActivity?: string;

  tier: PermissionTier;
  accuracy: AccuracyAuthorization;

  /** iOS: Motion & Fitness (CMMotionActivityManager). `'unavailable'` on Android, where the
   *  equivalent consent is `activityRecognition` below. */
  motionAuthorization: MotionAuthorization | 'unavailable';

  /** Android: the ACTIVITY_RECOGNITION runtime permission — "Physical activity" in the system
   *  dialog. `'unavailable'` on iOS, where the equivalent consent is `motionAuthorization` above.
   *
   *  TWO NAMES FOR ONE RUNG. Both platforms gate the same two things — the activity classifier that
   *  labels a leg walking/driving and one of the background wake paths — behind a consent the user
   *  can refuse independently of location, so the ladder shows exactly one of them and names it
   *  whatever the OS names it in Settings. A ladder that said "Motion & Fitness" on Android sends
   *  the tester looking for a row that does not exist. */
  activityRecognition: boolean | 'unavailable';

  /** Android: whether the app may post notifications. `'unavailable'` on iOS, which needs no
   *  equivalent — nothing in this SDK posts a notification there.
   *
   *  NOT A LOCATION RUNG, AND NOT COSMETIC. Android runs a tracking session inside a foreground
   *  service, and a foreground service must post a notification. From Android 13 POST_NOTIFICATIONS
   *  is a runtime permission, so a refused user gets a service whose notification is suppressed —
   *  the run still records, but the OS treats an app with no visible notification as a stronger
   *  candidate for being killed, and the tester loses the one on-device indication that a run is
   *  live. Below Android 13 the grant comes at install time and this reads `true` unless the user
   *  has switched notifications off in Settings. */
  notificationPermission: boolean | 'unavailable';

  provider?: ProviderState;
  sensors?: DeviceSensors;
  /** Undefined only when the read itself failed. */
  battery?: BatteryInfo;

  /** `selectedSessionId ?? currentSession()?.id`. THE SESSION EVERY DIAGNOSTIC TAB DESCRIBES. */
  sessionId?: string;

  /** The session was picked on Home rather than being the live one. */
  isPinnedSession: boolean;

  /** Accepted points stored against `sessionId`. */
  pointCount: number;

  /** The last error the SDK reported, kept until something replaces it. A cleared error is a field
   *  report nobody can answer. */
  lastError?: string;

  /** True while the SDK has suspended capture for a provider outage it is retrying on its own
   *  (between `CaptureSuspended` and `CaptureResumed`). The screen shows a "Waiting for GPS…"
   *  banner instead of `lastError` for this span — it is not something the user needs to fix. */
  isLocationSuspended: boolean;
};

// MARK: - LogEntry

/// One line of the on-screen event feed, kept in its three parts rather than pre-joined into a
/// string: the Events pane badges the kind and stacks the detail under the stamp, and a renderer
/// that has to re-split `"17:58:25  PROVIDER  auth always"` to do that breaks on the first detail
/// containing a double space. The durable capture log is still a text file — this is the screen's
/// copy, and only the screen's.
export type LogEntry = {
  /// Wall clock, HH:MM:SS. Local time on purpose: it is read against the tester's own watch.
  stamp: string;
  /// The channel — PROVIDER, PERM, FENCE, ERROR… Shown as the badge.
  kind: string;
  detail: string;
};

// MARK: - Not thresholds

/// How many lines the on-screen feed keeps. A list bound, not a decision: nothing compares it, and
/// the durable record is the capture log.
const LOG_CAPACITY = 300;

/// Cutoffs onBatteryThreshold() watches, independent of the SDK's own fixed `isLow` (15%). Wider
/// than isLow so a run also surfaces the "getting low" moment, not only the SDK's own bar.
const BATTERY_THRESHOLDS = [20, 10, 5];

/// The native battery STREAM (batteryState()/onBatteryChange) has been observed dropping,
/// splitting, or replaying stale fields between emissions — e.g. `percent` moves but
/// `isCharging`/`powerSource` stay stale, or a burst of rapid level changes replays an old value
/// for up to a minute before catching up. A plain one-shot getBatteryInfo() read has NOT shown
/// that problem, so a periodic poll self-heals whatever the stream missed or got wrong. 4 s:
/// snappy enough that "real time" holds up under fast changes, at the cost of more frequent
/// getBatteryInfo() calls than a production app doing only battery-triggered UI would want — a
/// host tuning for battery life should widen this back toward 15-30 s.
const BATTERY_POLL_MS = 4_000;

/// The page a session dump reads. `buildTrack` raises `truncated` when a page comes back full, so
/// both reads use the same bound and the warning stays honest.
const DUMP_PAGE_SIZE = 5000;

/// The configuration a restart replays. Never the bearer token: it is a credential and MMKV here is
/// not encrypted. Only the fact that there WAS one is kept, and such a configuration is not
/// replayed — sent without its token it would draw a 401, which by default stops tracking and
/// deletes every unsent row. The tester enters the token again. (On Android the SDK keeps its own
/// encrypted copy for uploads while the app is closed: `android.persistConfig`.)
const SYNC_CONFIG_KEY = 'sync.configuration';
const syncStorage = createMMKV();

// MARK: - Context

type TrackingContextValue = {
  state: ViewState<TrackingSnapshot>;
  sessions: TrackSession[];
  log: LogEntry[];
  captureLogSizeKB: number;

  /** SESSION PINNING. A session picked here wins over the live one, and all four diagnostic tabs
   *  read this single selection — so Track, Debug and Decisions always describe the same run. */
  selectedSessionId?: string;
  selectSession: (sessionId: string | undefined) => void;
  /** The pin, or the live session when nothing is pinned. */
  resolvedSessionId?: string;

  /** Track-tab render flags. Pure presentation; the tabs re-read them, nothing here recomputes. */
  snapToRoad: boolean;
  setSnapToRoad: (value: boolean) => void;
  showRawLayer: boolean;
  setShowRawLayer: (value: boolean) => void;

  /** The endpoint currently applied with `TrackerSync.configure`, or `undefined` when nothing is in
   *  force — a 401/403 tears the uploader down and clears this. It lives here rather than in the
   *  Sync screen because Home shows whether sync is wired, the Sync screen unmounts every time a
   *  tester leaves the tab, and the configuration has to be re-applied on a session change whether
   *  or not that screen is open. NOT a readback: the bridge exposes none, so this is what this app
   *  configured, not what the engine holds. */
  configuredSyncEndpoint?: string;

  /** Wires the uploader and remembers the choice across a process death — see `configureSync` in
   *  the provider for what is persisted and what deliberately is not. */
  configureSync: (options: SyncOptions) => Promise<string | undefined>;

  /** Tears the badge and the restored configuration down. Called on the two outcomes that stop the
   *  uploader without the host doing anything: 401 `authExpired` and Android's 403. */
  clearSyncConfiguration: () => void;

  /** Raised on `error(backgroundPermissionMissing)` and on a mid-session downgrade. A DEGRADATION,
   *  not a failure: the SDK keeps capturing in the foreground with only foreground authorization. */
  alwaysRationale?: string;
  dismissAlwaysRationale: () => void;

  refresh: () => Promise<void>;
  refreshPermissions: () => Promise<void>;
  loadSessions: () => Promise<void>;
  start: (tag?: string) => Promise<void>;
  stop: () => Promise<void>;

  requestForeground: () => Promise<PermissionTier>;
  requestBackground: () => Promise<string>;
  getBackgroundRequest: () => Promise<string>;
  requestMotion: () => Promise<MotionAuthorization | 'unavailable'>;
  requestActivityRecognition: () => Promise<boolean | 'unavailable'>;
  requestNotification: () => Promise<boolean | 'unavailable'>;
  shouldStopAsking: (attempts: number) => Promise<boolean>;
  openAppSettings: () => Promise<boolean>;
  /** Android: the phone maker's autostart screen, or the app's own settings page where there is
   *  none. */
  openOemBackgroundSettings: () => Promise<void>;

  shareCaptureLog: () => Promise<void>;
  clearCaptureLog: () => void;
  dumpSession: () => Promise<void>;
  showCurrentLocation: () => Promise<TrackerResult<TrackFix>>;

  /** For the tabs that write their own lines into the shared record — the Fences and Sync screens
   *  both do, because a crossing is often the explanation for what the tracking feed did next. */
  note: (kind: string, detail: string) => void;
};

/** What the Sync screen chooses and what a restore replays. The token is part of the request, not
 *  part of what is remembered — see `SYNC_CONFIG_KEY`. */
export type SyncOptions = {
  url: string;
  bearerToken?: string;
  autoSync: boolean;
  /** Android `onAuthExpired: 'pauseUploadsKeepTracking'`. */
  keepTrackingOn401: boolean;
};

/// The three `LocationPowerSaveMode`s that cost a screen-off session its route — the same set the
/// SDK's own notification warning uses. `foregroundOnly` leaves a running foreground service alone.
const BATTERY_SAVER_LIMITS = new Set<LocationPowerSaveMode>([
  'gpsDisabledWhenScreenOff',
  'allDisabledWhenScreenOff',
  'throttleRequestsWhenScreenOff',
]);

/// Battery Saver's own page where the device has one, the Settings root where it does not. No
/// plugin call: the SDK has none either, and React Native's Linking already starts an intent.
async function openBatterySaverSettings() {
  try {
    await Linking.sendIntent('android.settings.BATTERY_SAVER_SETTINGS');
  } catch {
    await Linking.sendIntent('android.settings.SETTINGS');
  }
}

/// Shown on the transition into a limiting mode, and on Start while one is already active.
function showBatterySaverAlert() {
  Alert.alert(
    'Battery Saver is limiting location',
    'With the screen off, Battery Saver stops or thins GPS on this device, so the route ' +
    'will have gaps. Turn it off to record the full route.',
    [
      { text: 'Not now', style: 'cancel' },
      {
        text: 'Open settings',
        onPress: () => void openBatterySaverSettings(),
      },
    ]
  );
}

const TrackingContext = createContext<TrackingContextValue | null>(null);

export function useTracking(): TrackingContextValue {
  const value = useContext(TrackingContext);
  if (!value) {
    throw new Error('useTracking must be used inside <TrackingProvider>');
  }
  return value;
}

// MARK: - Provider

export function TrackingProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ViewState<TrackingSnapshot>>({
    kind: 'idle',
  });
  const [sessions, setSessions] = useState<TrackSession[]>([]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [captureLogSizeKB, setCaptureLogSizeKB] = useState(0);
  const [selectedSessionId, setSelectedSessionId] = useState<
    string | undefined
  >(undefined);
  const [snapToRoad, setSnapToRoad] = useState(true);
  const [showRawLayer, setShowRawLayer] = useState(true);
  const [alwaysRationale, setAlwaysRationale] = useState<string | undefined>(
    undefined
  );
  const [configuredSyncEndpoint, setConfiguredSyncEndpoint] = useState<
    string | undefined
  >(undefined);

  const captureLog = useRef(new CaptureLog()).current;

  // The facts that are read rather than rendered. Kept in a ref for the same reason the iOS view
  // model marks them `@ObservationIgnored`: they are inputs to the snapshot, not a second copy of
  // it, and re-rendering on each one would redraw the tab on every provider callback.
  const facts = useRef<{
    tier: PermissionTier;
    accuracy: AccuracyAuthorization;
    motionAuthorization: MotionAuthorization | 'unavailable';
    activityRecognition: boolean | 'unavailable';
    notificationPermission: boolean | 'unavailable';
    provider?: ProviderState;
    sensors?: DeviceSensors;
    battery?: BatteryInfo;
    detectedActivity?: string;
    lastError?: string;
    isReady: boolean;
    isTracking: boolean;
    motionState: MotionState;
    pinnedSessionId?: string;
    /** True between the SDK's `CaptureSuspended` and `CaptureResumed` diagnostics — a provider
     *  outage it is already retrying on its own, not a failure the user needs to act on. Drives
     *  the "Waiting for GPS…" banner in place of the raw error text for that span. */
    isLocationSuspended: boolean;
  }>({
    tier: 'none',
    accuracy: 'approximate',
    motionAuthorization: 'notDetermined',
    activityRecognition: false,
    notificationPermission: false,
    isReady: false,
    isTracking: false,
    motionState: 'stopped',
    isLocationSuspended: false,
  });

  const hasStarted = useRef(false);

  /// The options last applied, kept for the session-change re-push. A ref, not state: nothing
  /// renders it — `configuredSyncEndpoint` is what the badges read.
  const syncConfiguration = useRef<SyncOptions | undefined>(undefined);
  const hasRestoredSync = useRef(false);

  // Live sync needs an accepted-point signal per running session (Android does not auto-enqueue the
  // sync worker on accepted points even with autoSync on — requestSync() must be called after each
  // one). Re-pointed at the new session's onPoints stream on every start(), torn down on stop().
  const unsubscribePoints = useRef<() => void>(() => { });

  // MARK: - The on-screen feed

  /// One monospaced line, newest first, capped at LOG_CAPACITY.
  const record = useCallback((kind: string, detail: string) => {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    const stamp = `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
    setLog((previous) =>
      [{ stamp, kind, detail }, ...previous].slice(0, LOG_CAPACITY)
    );
  }, []);

  const note = useCallback(
    (kind: string, detail: string) => {
      captureLog.note(kind, detail);
      setCaptureLogSizeKB(captureLog.sizeKB());
    },
    [captureLog]
  );

  // MARK: - Snapshot plumbing

  const makeSnapshot = useCallback(
    (sessionId: string | undefined, pointCount: number): TrackingSnapshot => ({
      isReady: facts.current.isReady,
      isTracking: facts.current.isTracking,
      motionState: facts.current.motionState,
      detectedActivity: facts.current.detectedActivity,
      tier: facts.current.tier,
      accuracy: facts.current.accuracy,
      motionAuthorization: facts.current.motionAuthorization,
      activityRecognition: facts.current.activityRecognition,
      notificationPermission: facts.current.notificationPermission,
      provider: facts.current.provider,
      sensors: facts.current.sensors,
      battery: facts.current.battery,
      sessionId,
      isPinnedSession: facts.current.pinnedSessionId != null,
      pointCount,
      lastError: facts.current.lastError,
      isLocationSuspended: facts.current.isLocationSuspended,
    }),
    []
  );

  /// Rebuilds everything except the two numbers that cost a database read.
  const rebuildSnapshot = useCallback(() => {
    setState((previous) => {
      if (previous.kind !== 'loaded') {
        return previous;
      }
      return {
        kind: 'loaded',
        value: makeSnapshot(
          previous.value.sessionId,
          previous.value.pointCount
        ),
      };
    });
  }, [makeSnapshot]);

  /// Mutates in place, or does nothing before the first load. Nothing here is the source of truth —
  /// the next `refresh()` rebuilds from storage regardless.
  const mutate = useCallback(
    (change: (snapshot: TrackingSnapshot) => TrackingSnapshot) => {
      setState((previous) =>
        previous.kind === 'loaded'
          ? { kind: 'loaded', value: change(previous.value) }
          : previous
      );
    },
    []
  );

  // MARK: - Reads

  /// Rebuilds the snapshot, resolving the session the whole app is describing.
  const refresh = useCallback(async () => {
    try {
      // SESSION PINNING: a session picked on Home wins over the live one.
      const sessionId =
        facts.current.pinnedSessionId ??
        (await Tracker.currentSession())?.id ??
        undefined;

      // A missing session id would count every point in the database, which reads as a wildly wrong
      // number for a run that has not started yet.
      const pointCount = sessionId ? await Tracker.getCount({ sessionId }) : 0;

      const sdkState = await Tracker.getState();
      facts.current.isReady = sdkState.isReady;
      facts.current.isTracking = sdkState.isTracking;
      facts.current.motionState = sdkState.motionState;
      facts.current.provider = sdkState.providerState;

      setState({ kind: 'loaded', value: makeSnapshot(sessionId, pointCount) });
      setCaptureLogSizeKB(captureLog.sizeKB());
    } catch (error) {
      note('NOTE', `refresh failed: ${String(error)}`);
      setState({ kind: 'failed', message: String(error) });
    }
  }, [captureLog, makeSnapshot, note]);

  const loadSessions = useCallback(async () => {
    try {
      setSessions(await Tracker.getSessions());
    } catch (error) {
      // Never swallowed: an empty picker and a failed query look identical on screen.
      note('NOTE', `sessions could not be loaded: ${String(error)}`);
      record('SESSIONS', `could not be loaded — ${String(error)}`);
    }
  }, [note, record]);

  /// Re-reads the authorization tier, accuracy, motion consent and sensors.
  ///
  /// Called after every request and whenever Home reappears, because all of them move underneath a
  /// running app: the user can revoke location in Settings, downgrade background authorization days
  /// after a provisional grant, or switch off precise location without touching the tier at all.
  const refreshPermissions = useCallback(async () => {
    try {
      facts.current.tier = await Tracker.permissions.getTier();
      facts.current.accuracy = await Tracker.permissions.getAccuracy();
    } catch (error) {
      record('PERM', `could not be read — ${String(error)}`);
    }
    try {
      // No Platform.OS branch: the ios namespace is always present and rejects
      // `unsupportedOnPlatform` on Android, which is the answer rather than an error.
      facts.current.motionAuthorization =
        await Tracker.ios.getMotionAuthorization();
    } catch {
      facts.current.motionAuthorization = 'unavailable';
    }
    try {
      // The Android half of the same rung, read the same way and for the same reason: the android
      // namespace is always present and rejects `unsupportedOnPlatform` on iOS. Reading BOTH on
      // every refresh is what lets the ladder pick the rung by which read succeeded rather than by
      // a Platform.OS branch it would then have to keep in sync with the bridge.
      facts.current.activityRecognition =
        await Tracker.android.hasActivityRecognition();
    } catch {
      facts.current.activityRecognition = 'unavailable';
    }
    try {
      // Read on every refresh rather than once, because this is the permission a user is most
      // likely to switch off from the notification shade itself — long-press, Turn off — while the
      // run that posted it is still going.
      facts.current.notificationPermission =
        await Tracker.android.hasNotificationPermission();
    } catch {
      facts.current.notificationPermission = 'unavailable';
    }
    try {
      facts.current.sensors = await Tracker.getSensors();
    } catch (error) {
      record('SENSORS', `could not be probed — ${String(error)}`);
    }
    try {
      facts.current.battery = await Tracker.getBatteryInfo();
    } catch {
      facts.current.battery = undefined;
    }
    try {
      // The provider snapshot, read HERE rather than only in refresh().
      //
      // The capture log's run header is written straight after this call and before the first
      // refresh(), so without this read every field log opens with "PROVIDER | not read yet" — and
      // that line is the one that answers "why is nothing being recorded": it carries gpsEnabled,
      // networkEnabled and fusedAvailable on Android, locationServicesEnabled on iOS. A run header
      // missing it sends the reader to adb for a fact the app already had.
      const sdkState = await Tracker.getState();
      facts.current.isReady = sdkState.isReady;
      facts.current.isTracking = sdkState.isTracking;
      facts.current.motionState = sdkState.motionState;
      facts.current.provider = sdkState.providerState;
    } catch (error) {
      record('PROVIDER', `could not be read — ${String(error)}`);
    }
    rebuildSnapshot();
  }, [rebuildSnapshot, record]);

  // MARK: - Battery reconciliation
  //
  // Corrects for the native battery stream's observed field-dropping (see BATTERY_POLL_MS above)
  // by re-reading the one-shot getBatteryInfo(), which has not shown the same problem. Logged only
  // when it actually disagrees with what the stream last reported, so a healthy stream produces no
  // extra lines.
  const reconcileBattery = useCallback(async () => {
    try {
      const battery = await Tracker.getBatteryInfo();
      const previous = facts.current.battery;
      const changed =
        !previous ||
        previous.percent !== battery.percent ||
        previous.isCharging !== battery.isCharging ||
        previous.powerSource !== battery.powerSource ||
        previous.isLow !== battery.isLow;
      if (!changed) {
        return;
      }
      facts.current.battery = battery;
      mutate((snapshot) => ({ ...snapshot, battery }));
      record(
        'BATTERY',
        `reconciled — ${battery.percent ?? '—'}%` +
        `${battery.isCharging ? ' (charging)' : ''}` +
        `${battery.isLow ? ' · low' : ''} · ${battery.powerSource}`
      );
    } catch {
      // Silent: this is a self-heal poll, not a user-initiated read. A failed one leaves the
      // stream's last value in place rather than clearing a reading that was fine.
    }
  }, [mutate, record]);

  // MARK: - Events

  /// Authorization moves underneath a running app, and both directions matter.
  ///
  /// A mid-session downgrade is the case hosts forget: the OS may confirm a provisional background
  /// grant with the user days later and take it away, and the tracker keeps running with less than
  /// it started with. The rationale is raised rather than the session torn down.
  const handleProviderChange = useCallback(
    (provider: ProviderState) => {
      const previous = facts.current.provider;
      facts.current.provider = provider;
      facts.current.tier = provider.permissionTier;
      facts.current.accuracy = provider.accuracyAuthorization;
      rebuildSnapshot();
      record(
        'PROVIDER',
        `auth ${provider.permissionTier} · accuracy ${provider.accuracyAuthorization}` +
        ` · powerSave ${provider.powerSave ? 'on' : 'off'}` +
        (provider.android
          ? ` · locationPowerSave ${provider.android.locationPowerSaveMode}`
          : '')
      );

      // In-app battery-saver prompt (README "To warn inside your own UI as well"). Raised once on
      // the transition INTO a mode that cuts screen-off tracking, not on every provider change
      // while it lasts. The SDK's notification warns too; this is the host-side half.
      const limits = (reading?: ProviderState) =>
        BATTERY_SAVER_LIMITS.has(
          reading?.android?.locationPowerSaveMode ?? 'noChange'
        );
      if (limits(provider) && !limits(previous)) {
        record(
          'POWER',
          `battery saver limits location: ${provider.android?.locationPowerSaveMode}`
        );
        showBatterySaverAlert();
      }

      if (
        previous?.permissionTier === 'always' &&
        provider.permissionTier !== 'always'
      ) {
        setAlwaysRationale(
          'Background authorization was withdrawn while a run was in progress. Tracking continues ' +
          'while the app is open; it stops as soon as the app is backgrounded. Allow "Always" ' +
          'again to record complete trips.'
        );
        record('PERM', `downgraded from always to ${provider.permissionTier}`);
      }

      if (provider.permissionTier === 'none') {
        facts.current.lastError =
          'Location authorization was withdrawn; no fix can be delivered.';
        rebuildSnapshot();
      }

      if (provider.ios && !provider.ios.locationServicesEnabled) {
        facts.current.lastError =
          'Location Services is switched off for this device.';
        rebuildSnapshot();
      }

      // A provider outage is transient by nature — GPS/network flip back on and the SDK
      // resumes on its own. Leaving the old error pinned after recovery reads as "still
      // broken" when it is not, so clear it the moment the providers report healthy again.
      const recovered =
        (provider.ios && provider.ios.locationServicesEnabled) ||
        (provider.android &&
          provider.android.gpsEnabled &&
          provider.android.networkEnabled);
      // fixTimeout is the code that actually lands here most often: the SDK logs
      // locationDisabled first, then immediately follows it with a fixTimeout for the
      // in-flight one-shot, which overwrites lastError last — so both codes need clearing.
      const isStaleProviderError =
        facts.current.lastError?.startsWith('locationDisabled') ||
        facts.current.lastError?.startsWith('fixTimeout');
      if (recovered && isStaleProviderError) {
        facts.current.lastError = undefined;
        rebuildSnapshot();
      }

      // Belt-and-suspenders against `isLocationSuspended` sticking: `CaptureResumed` only fires
      // when the SDK resumes a capture that was still live. If the outage ends while stopped —
      // tracking is off when providers recover, then a fresh start() runs clean — no
      // CaptureResumed ever arrives, and the flag (and banner) would otherwise stay stuck true
      // forever. A direct provider-recovery check catches that path too.
      if (recovered && facts.current.isLocationSuspended) {
        facts.current.isLocationSuspended = false;
        rebuildSnapshot();
      }
    },
    [rebuildSnapshot, record]
  );

  /// `backgroundPermissionMissing` is a DEGRADATION, not a failure.
  ///
  /// The SDK emits it and keeps capturing rather than refusing to start, because refusing throws
  /// away the foreground case entirely — a user with the app open on a walk would get nothing. The
  /// sample's job here is to show the rationale and carry on, which is the handling a host copies.
  const handleError = useCallback(
    (code: string, message: string) => {
      if (code === 'backgroundPermissionMissing') {
        setAlwaysRationale(message);
        record('DEGRADED', `${code} — foreground tracking continues`);
      } else if (code === 'fixTimeout' && facts.current.isLocationSuspended) {
        // Companion of a locationDisabled outage already surfacing as the "Waiting for GPS…"
        // banner — the one-shot this describes could not have succeeded with providers already
        // known down, so it is not new information. Kept in the capture log for diagnostics,
        // but not promoted to lastError: that would flash the raw error text over the banner
        // for the same outage the banner already explains.
        record(
          'ERROR',
          `${code} — ${message} (suppressed: location already known unavailable)`
        );
      } else {
        facts.current.lastError = `${code}: ${message}`;
        record('ERROR', `${code} — ${message}`);
      }
      rebuildSnapshot();
    },
    [rebuildSnapshot, record]
  );

  /// THE CAPTURE LOG IS WRITTEN FIRST, EVERY TIME.
  ///
  /// It is the durable record; the on-screen feed is a convenience capped at 300 lines. An order
  /// that formatted the UI line first would put the cheap, disposable half of this function ahead of
  /// the half a field report depends on.
  const handleEvent = useCallback(
    async (event: TrackerEvent) => {
      captureLog.event(event);
      setCaptureLogSizeKB(captureLog.sizeKB());

      switch (event.type) {
        case 'location':
          mutate((snapshot) => ({
            ...snapshot,
            pointCount: snapshot.pointCount + 1,
          }));
          record(
            'POINT',
            `${event.point.accuracyM.toFixed(1)}m · ${event.point.acceptReason}`
          );
          // A stored fix is definitive proof the pipeline recovered — clear any stale
          // fixTimeout/locationDisabled error rather than leave it pinned on screen.
          if (facts.current.lastError || facts.current.isLocationSuspended) {
            facts.current.lastError = undefined;
            facts.current.isLocationSuspended = false;
            rebuildSnapshot();
          }
          break;

        case 'locationRejected':
          record(
            event.decision.verdict.toUpperCase(),
            `${event.decision.reason} · moved ${event.decision.distanceMovedM.toFixed(1)}m` +
            ` · σ${event.decision.sigma.toFixed(1)}/${event.decision.threshold.toFixed(1)}`
          );
          break;

        case 'motionChange':
          facts.current.motionState = event.state;
          mutate((snapshot) => ({ ...snapshot, motionState: event.state }));
          record('MOTION', event.state);
          break;

        case 'activityChange':
          facts.current.detectedActivity = event.activity;
          mutate((snapshot) => ({
            ...snapshot,
            detectedActivity: event.activity,
          }));
          record(
            'ACTIVITY',
            `${event.activity} · confidence ${event.confidence}`
          );
          break;

        case 'enabledChange':
          facts.current.isTracking = event.enabled;
          mutate((snapshot) => ({ ...snapshot, isTracking: event.enabled }));
          record('ENABLED', event.enabled ? 'tracking' : 'stopped');
          // A session has just opened or closed: the picker and the resolved session both move.
          await loadSessions();
          await refresh();
          break;

        case 'providerChange':
          handleProviderChange(event.state);
          break;

        case 'heartbeat':
          record('HEART', new Date(event.atMs).toLocaleTimeString());
          break;

        // Recorded here as well as on the Fences screen: a tester reading one feed should not have
        // to know which screen owns which event, and a crossing is often the explanation for what
        // the tracking feed did next.
        case 'geofenceEnter':
          record('FENCE', `enter ${event.crossing.geofenceId}`);
          break;
        case 'geofenceExit':
          record('FENCE', `exit ${event.crossing.geofenceId}`);
          break;
        case 'geofenceDwell':
          record('FENCE', `dwell ${event.crossing.geofenceId}`);
          break;
        case 'geofenceAdded':
          record(
            'FENCE',
            `added ${event.geofence.id} @${event.geofence.radiusM}m`
          );
          break;
        case 'geofenceRemoved':
          record('FENCE', `removed ${event.geofenceId}`);
          break;

        case 'batteryChange':
          facts.current.battery = event.battery;
          mutate((snapshot) => ({ ...snapshot, battery: event.battery }));
          record(
            'BATTERY',
            `${event.battery.percent ?? '—'}%` +
            `${event.battery.isCharging ? ' (charging)' : ''}` +
            `${event.battery.isLow ? ' · low' : ''}`
          );
          break;

        case 'powerSaveChange':
          record('POWER', event.enabled ? 'power save on' : 'power save off');
          await refreshPermissions();
          break;

        case 'sessionInterrupted':
          // Reported, not adopted. `start()` opens a fresh session; this row is the evidence that
          // the OS terminated the process mid-run.
          record('SESSION', `interrupted ${event.session.id.slice(0, 8)}`);
          await loadSessions();
          break;

        case 'diagnostic':
          record('DIAG', event.message);
          // The SDK's own words for entering/leaving a provider outage it is retrying on its
          // own — matched by message text because the union has no typed case for either yet
          // (they arrive as `unhandled TrackerEvent: Capture{Suspended,Resumed}`).
          if (event.message.includes('CaptureSuspended')) {
            facts.current.isLocationSuspended = true;
            rebuildSnapshot();
          } else if (event.message.includes('CaptureResumed')) {
            facts.current.isLocationSuspended = false;
            facts.current.lastError = undefined;
            rebuildSnapshot();
          }
          break;

        case 'error':
          handleError(event.code, event.message);
          break;

        default:
          record('EVENT', 'unrecognised event — SDK is newer than this build');
      }
    },
    [
      captureLog,
      handleError,
      handleProviderChange,
      loadSessions,
      mutate,
      record,
      rebuildSnapshot,
      refresh,
      refreshPermissions,
    ]
  );

  // MARK: - Lifecycle
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void refreshPermissions();
      }
    });
    return () => subscription.remove();
  }, [refreshPermissions]);

  /// Permissions, then the run header, then the sessions, then the event stream.
  ///
  /// The order is the content. The run header carries the permission and sensor context that makes
  /// every line after it interpretable, so it has to be written before the first event can arrive —
  /// and the events have to be consumed last, because a subscription opened first would deliver
  /// lines into a log with no banner above them.
  useEffect(() => {
    if (hasStarted.current) {
      return;
    }
    hasStarted.current = true;

    let unsubscribeEvents = () => { };
    let unsubscribeState = () => { };
    let unsubscribeProvider = () => { };
    let unsubscribeBatteryThreshold = () => { };
    let batteryPollTimer: ReturnType<typeof setInterval> | undefined;

    const boot = async () => {
      setState({ kind: 'loading' });

      // ready() first — never swallow the result. Everything downstream is gated on the runtime it
      // builds, so a silent failure here presents as `permissionDenied` on a Start tap long
      // afterwards, with a granted permission ladder sitting directly beneath it.
      //
      // persistRawFixes / persistRawPoints / persistDecisions are OFF by default in the SDK because
      // they are diagnostics, not production behaviour. The sample turns them on because the sample
      // exists to diagnose: layers 1 and 2 of the three-layer reading have no other source.
      const result = await Tracker.ready({
        // The ONLY licence route, on both platforms. Neither the Android manifest meta-data nor the
        // iOS Info.plist key is used any more: the Android integration guide withdrew the manifest
        // route entirely, and `TrackerConfig.license` is honoured by both SDKs, so one mechanism in
        // one place beats two that can disagree. The token is inlined from `example/.env` at build
        // time (see babel.config.js) and `.env` is gitignored.
        //
        // `undefined` when no `.env` is present. That is fine here and NOT worth guarding: both
        // SDKs waive the licence on a debuggable install, so development works with no token at
        // all, and on a release build the omission surfaces as `licenseMissing` from this very
        // call — which the `!result.ok` branch below already records.
        license: TRACKER_LICENSE,
        trackingMode: 'adaptive',
        accuracy: { profile: 'balanced' },
        // 1 s, against a default of 60 s. The default is a battery figure and it is the right one
        // for a delivery day; a sample whose whole purpose is diagnosis should sample at the rate
        // the thing being diagnosed happens.
        intervalMs: 1000,
        // MUST be <= intervalMs whenever adaptiveCadence is on (it is, by default). intervalMs
        // selects only the BASE tier, so leaving this at its 12 s default while asking for a 1 s
        // base inverts the ladder — the SDK would sample fastest while parked and slowest while
        // driving. iOS SDK 1.0.5 refuses that outright: ready() resolves
        // { ok:false, code:'invalidConfig' } and configures NOTHING. The alternative is
        // ios.speedAdaptiveCadence, which derives the cadence from speed and makes the ladder moot.
        vehicularIntervalMs: 1000,
        // …and the burst tier has to keep up with the tier it accelerates. Both SDKs refuse a
        // turnBurstIntervalMs slower than that tier (EC-45/EC-121a) — a "faster" tier that is
        // slower makes turn geometry worse while reading as a feature — and with adaptiveCadence
        // on, the tier it accelerates is vehicularIntervalMs, now 1 s. At 1 s base the burst is a
        // no-op by construction; the sample is already sampling as fast as the burst would.
        turnBurstIntervalMs: 1000,
        persistRawFixes: true,
        persistRawPoints: true,
        persistDecisions: true,
        android: {
          // MUST be <= intervalMs. Android's GeolocationConfig defaults it to 30 s and the SDK
          // validates `intervalMs >= fastestIntervalMs`, so asking for a 1 s cadence without moving
          // this floor makes ready() refuse with `invalidConfig … EC-120`. A refused ready() is not
          // a warning: nothing downstream is configured, so start() opens a session that never
          // receives a fix and every getCurrentLocation() ends in fixTimeout — which reads like a
          // dead GPS and is not. iOS has no equivalent floor, which is why this lives in the
          // android namespace rather than in the shared block.
          fastestIntervalMs: 1000,
          // Headless delivery. Both flags or nothing: stopOnTerminate: true stops the foreground
          // service with the task, so there would be no events left to dispatch. The handler is
          // registered in example/index.js — the bundle root is all a headless boot evaluates.
          enableHeadless: true,
          stopOnTerminate: false,
          notificationTitle: 'Tracker-RN tracking your location',
          notificationText: 'Location is being tracked in the background',
          // The launcher icon's motif, not the launcher bitmap: Android alpha-masks a small icon
          // from API 21 on, so @mipmap/ic_launcher — an opaque rounded square — would post a solid
          // white square. `drawable/ic_stat_tracker.xml` carries the same shape on a transparent
          // ground. Resolved by NAME on the host app's resources, so the drawable must live in
          // example/android/app/src/main/res/drawable/ and keep this exact filename.
          notificationSmallIconResName: 'ic_stat_tracker',
          // Battery-saver warning (Android SDK 1.0.11-alpha02). On by default; set explicitly here
          // with the sample's own wording so a test can tell the bridge carried the keys: turn
          // Battery Saver on, lock the screen, and the notification body must read THIS text with
          // THIS button label — the SDK's default English text means the keys were dropped. It
          // replaces `notificationText` only while battery saver limits screen-off location.
          showBatterySaverWarning: true,
          batterySaverWarningText:
            'Tracker-RN: Battery Saver is limiting location with the screen off. Tap to turn it off.',
          batterySaverActionLabel: 'Battery Saver settings',
        },
      });
      record('TRACKER_LICENSE', `${TRACKER_LICENSE}`);
      captureLog.note('TRACKER_LICENSE', `${TRACKER_LICENSE}`);
      if (!result.ok) {
        record('READY', `failed — ${result.code}: ${result.message}`);
        // The capture log too, not only the on-screen feed: a run whose configuration was refused
        // explains every empty block below it, and that fact has to survive in the durable record.
        captureLog.note('READY', `failed — ${result.code}: ${result.message}`);
        facts.current.lastError = `${result.code}: ${result.message}`;
      } else {
        record('READY', 'ready() succeeded');
        captureLog.note('READY', 'ready() succeeded');
      }

      await refreshPermissions();

      captureLog.runHeader({
        sensors: facts.current.sensors,
        tier: facts.current.tier,
        accuracy: facts.current.accuracy,
        motion: String(facts.current.motionAuthorization),
        activity: String(facts.current.activityRecognition),
        notifications: String(facts.current.notificationPermission),
        provider: facts.current.provider,
      });
      setCaptureLogSizeKB(captureLog.sizeKB());

      await loadSessions();
      await refresh();

      unsubscribeEvents = onTrackerEvent((event) => {
        if (event.type === 'enabledChange' || event.type === 'error') {
          console.log('EVT', JSON.stringify(event));
        }
        void handleEvent(event);
      });
      unsubscribeState = onStateChange((sdkState) => {
        console.log('STATE', JSON.stringify(sdkState));
        facts.current.isReady = sdkState.isReady;
        facts.current.isTracking = sdkState.isTracking;
        facts.current.motionState = sdkState.motionState;
        facts.current.provider = sdkState.providerState;
        rebuildSnapshot();
      });
      unsubscribeProvider = onProviderStateChange((providerState) => {
        console.log('PROVIDER', JSON.stringify(providerState));
        handleProviderChange(providerState);
      });
      unsubscribeBatteryThreshold = onBatteryThreshold(
        BATTERY_THRESHOLDS,
        (crossing) => {
          record(
            'BATTERY',
            `crossed ${crossing.threshold}% ${crossing.crossing} — now ${crossing.percent}%`
          );
        }
      );
      batteryPollTimer = setInterval(() => {
        void reconcileBattery();
      }, BATTERY_POLL_MS);
    };

    void boot();

    return () => {
      unsubscribeEvents();
      unsubscribeState();
      unsubscribeProvider();
      unsubscribeBatteryThreshold();
      unsubscribePoints.current();
      if (batteryPollTimer) {
        clearInterval(batteryPollTimer);
      }
    };
    // Deliberately once, for the life of the app. A second run would open a second subscription and
    // double every line in the log and in the feed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // MARK: - Tracking

  const start = useCallback(
    async (tag?: string) => {
      note('NOTE', `start requested tag=${tag ?? 'none'}`);

      // Example-app policy, not an SDK rule: refuse to start while battery saver cuts screen-off
      // location, because the run would record a route full of straight-line gaps. Read fresh —
      // a mode that was already on before Start fires no providerChange.
      const mode = (await Tracker.getState()).providerState.android
        ?.locationPowerSaveMode;
      if (mode && BATTERY_SAVER_LIMITS.has(mode)) {
        record('START', `blocked — battery saver limits location: ${mode}`);
        note('NOTE', `start blocked locationPowerSaveMode=${mode}`);
        showBatterySaverAlert();
        return;
      }

      const result = await Tracker.start(tag);
      // The CODE is the diagnostic, not the message: `message` is free text from the native SDK,
      // `code` is the contract. A refusal after a Location Services off→on cycle should name which.
      if (!result.ok) {
        console.log('START', result.code, result.message);
      }
      if (result.ok) {
        // Starting a run releases the pin: the instruments follow the run that was just started,
        // which is what somebody pressing Start is asking for.
        facts.current.pinnedSessionId = undefined;
        setSelectedSessionId(undefined);
        facts.current.lastError = undefined;
        // NOT isLocationSuspended: start() resolving ok means tracking is enabled at the API
        // level, not that providers are healthy. The SDK can suspend capture the same instant
        // (see CaptureSuspended racing this branch) — clobbering the flag here let a same-cycle
        // fixTimeout slip past the dedupe guard in handleError and get promoted to lastError.
        record('START', `session ${result.value.id.slice(0, 8)}`);

        unsubscribePoints.current();
        unsubscribePoints.current = onPoints(result.value.id, () => {
          void TrackerSync.requestSync();
        });
      } else {
        // A refusal is not a crash and not a silent no-op. `start()` refuses for exactly two
        // reasons — no authorization at all, and reduced accuracy — and both are fixable by the
        // user, so both have to reach the screen.
        facts.current.lastError = `${result.code}: ${result.message}`;
        record('START', `refused — ${result.code}: ${result.message}`);
        note(
          'NOTE',
          `start refused code=${result.code} message=${result.message}`
        );
      }
      await loadSessions();
      await refresh();
    },
    [loadSessions, note, record, refresh]
  );

  const stop = useCallback(async () => {
    note('NOTE', 'stop requested');
    unsubscribePoints.current();
    unsubscribePoints.current = () => { };
    const result = await Tracker.stop();
    if (result.ok) {
      record(
        'STOP',
        `session ${result.value ? result.value.id.slice(0, 8) : '—'}`
      );
    } else {
      facts.current.lastError = `${result.code}: ${result.message}`;
      record('STOP', `failed — ${result.code}: ${result.message}`);
    }
    await loadSessions();
    await refresh();
  }, [loadSessions, note, record, refresh]);

  // MARK: - The permission ladder
  //
  // Every rung is routed through here rather than called straight off `Tracker.permissions` so the
  // outcome reaches the capture log. Authorization is the single largest variable between two field
  // runs of the same scenario, and a log that does not record when it changed cannot explain them.

  const requestForeground = useCallback(async () => {
    const tier = await Tracker.permissions.requestForeground();
    note('PERM', `requestForeground -> ${tier}`);
    record('PERM', `foreground → ${tier}`);
    await refreshPermissions();
    return tier;
  }, [note, record, refreshPermissions]);

  const requestBackground = useCallback(async () => {
    const result = await Tracker.permissions.requestBackground();
    note('PERM', `requestBackground -> ${result.kind}`);
    record('PERM', `background → ${result.kind}`);
    await refreshPermissions();
    return result.kind;
  }, [note, record, refreshPermissions]);

  // Read-only twin of requestBackground(): on Android 11+ the SDK already knows a request would
  // land on `needsSettings` (no system dialog exists for "Allow all the time" past API 29), so the
  // ladder can show the Settings button straight away instead of making the host tap a "Request
  // background" button that is known to go nowhere.
  const getBackgroundRequest = useCallback(async () => {
    const result = await Tracker.permissions.getBackgroundRequest();
    note('PERM', `getBackgroundRequest -> ${result.kind}`);
    return result.kind;
  }, [note]);

  const requestMotion = useCallback(async () => {
    try {
      const result = await Tracker.ios.requestMotion();
      note('PERM', `requestMotion -> ${result}`);
      record('PERM', `motion → ${result}`);
      await refreshPermissions();
      return result;
    } catch {
      // Android: `unsupportedOnPlatform`. Not an error to show — the rung simply does not exist
      // there, and the ladder says so rather than offering a button that cannot work.
      record('PERM', 'motion → unavailable on this platform');
      return 'unavailable' as const;
    }
  }, [note, record, refreshPermissions]);

  /// The Android rung 4. ACTIVITY_RECOGNITION is a runtime permission like the location pair, so
  /// this raises a real system dialog ("Physical activity") — and, like the location prompts, two
  /// refusals make it permanently denied and only Settings can move it afterwards.
  const requestActivityRecognition = useCallback(async () => {
    try {
      const granted = await Tracker.android.requestActivityRecognition();
      note('PERM', `requestActivityRecognition -> ${granted}`);
      record(
        'PERM',
        `activity recognition → ${granted ? 'granted' : 'denied'}`
      );
      await refreshPermissions();
      return granted;
    } catch {
      // iOS: `unsupportedOnPlatform`, the mirror image of requestMotion() on Android.
      record('PERM', 'activity recognition → unavailable on this platform');
      return 'unavailable' as const;
    }
  }, [note, record, refreshPermissions]);

  /// The Android rung 5, and only on Android 13+.
  ///
  /// Below API 33 the SDK's `notificationPermissions()` is an empty array, so the bridge raises no
  /// dialog and resolves the current state — the call is safe at every API level and the ladder does
  /// not need a version check to make it. What the ladder DOES need the version for is the sentence
  /// it shows: below 33 a `false` here means the user switched notifications off in Settings, and
  /// telling them to answer a dialog that will never appear is worse than saying nothing.
  const requestNotification = useCallback(async () => {
    try {
      const granted = await Tracker.android.requestNotification();
      note('PERM', `requestNotification -> ${granted}`);
      record('PERM', `notifications → ${granted ? 'granted' : 'denied'}`);
      await refreshPermissions();
      return granted;
    } catch {
      // iOS: `unsupportedOnPlatform`. Nothing in this SDK posts a notification there.
      record('PERM', 'notifications → unavailable on this platform');
      return 'unavailable' as const;
    }
  }, [note, record, refreshPermissions]);

  const shouldStopAsking = useCallback(
    (attempts: number) => Tracker.permissions.shouldStopAsking(attempts),
    []
  );

  const openAppSettings = useCallback(
    () => Tracker.permissions.openAppSettings(),
    []
  );

  const openOemBackgroundSettings = useCallback(async () => {
    const opened = await Tracker.android.openOemBackgroundSettings();
    note('OEM', `openOemBackgroundSettings -> ${opened}`);
    if (!opened) {
      await Tracker.permissions.openAppSettings();
    }
  }, [note]);

  // MARK: - The capture log

  const shareCaptureLog = useCallback(async () => {
    if (captureLog.isEmpty()) {
      record('LOG', 'nothing to share yet');
      return;
    }
    try {
      // Every line is appended to disk as it is written (see CaptureLog); flush waits for that
      // queue to drain so the shared file reflects everything up to this press, not everything up
      // to the last completed disk write.
      await captureLog.flush();
      await Share.open({
        url: `file://${captureLog.filePath}`,
        type: 'text/plain',
        filename: 'capture-log',
        failOnCancel: false,
      });
    } catch (error) {
      record('LOG', `share failed — ${String(error)}`);
    }
  }, [captureLog, record]);

  /// Step 2 of the field-run protocol, immediately before a run. The run banner is re-emitted, so
  /// clearing does not cost the device and permission context the run is about to be read against.
  const clearCaptureLog = useCallback(() => {
    captureLog.clear();
    setCaptureLogSizeKB(captureLog.sizeKB());
    record('LOG', 'cleared');
  }, [captureLog, record]);

  /// Writes the four analysis blocks and the track summary for the resolved session.
  ///
  /// This is the "After" half of the field-run protocol, and without a caller HIST never exists —
  /// which would leave the most useful block in the log unreachable from the device that recorded
  /// it.
  const dumpSession = useCallback(async () => {
    const sessionId =
      state.kind === 'loaded' ? state.value.sessionId : undefined;
    if (!sessionId) {
      record('DUMP', 'no session selected');
      return;
    }
    try {
      const query = { sessionId, limit: DUMP_PAGE_SIZE };
      const rawFixes = await Tracker.getRawFixes(sessionId);
      const decisions = await Tracker.getDecisions(
        sessionId,
        DUMP_PAGE_SIZE,
        0
      );
      const points = await Tracker.getPoints(query);

      captureLog.sessionDump({ sessionId, rawFixes, decisions, points });

      const track = await Tracker.buildTrack(query, { snapToRoad });
      captureLog.trackSummary(track);

      setCaptureLogSizeKB(captureLog.sizeKB());
      record(
        'DUMP',
        `${sessionId.slice(0, 8)} — ${rawFixes.length} raw → ${points.length} stored`
      );
    } catch (error) {
      facts.current.lastError = String(error);
      record('DUMP', `failed — ${String(error)}`);
      rebuildSnapshot();
    }
  }, [captureLog, rebuildSnapshot, record, snapToRoad, state]);

  /// One fix, without a session — the `getCurrentLocation()` path.
  ///
  /// Deliberately callable while stopped, because that is the case it exists for: a host asking
  /// "where am I" before any track is being recorded. The fix is reported and never stored: a
  /// button on a diagnostics screen must not add points to the track being measured.
  const showCurrentLocation = useCallback(async () => {
    const result = await Tracker.getCurrentLocation();
    if (result.ok) {
      const detail =
        `${result.value.latitude.toFixed(5)}, ${result.value.longitude.toFixed(5)} ` +
        `±${result.value.accuracyM.toFixed(0)} m`;
      note('ONESHOT', detail);
      record('ONESHOT', detail);
    } else {
      // The message carries the diagnostic — authorization, master switch, accuracy grant, power
      // save. Logged whole rather than summarised, because summarising it is what turns a settings
      // problem into a bug report. On iOS every failure collapses to `fixTimeout`: read the
      // message, do not branch on the code for this method.
      note('ONESHOT', `${result.code} — ${result.message}`);
      record('ONESHOT', `${result.code} — ${result.message}`);
    }
    // Returned as well as logged: the button that triggers this shows the fix (or the error)
    // right where it was pressed, rather than sending the tester hunting through Events for it.
    return result;
  }, [note, record]);

  // MARK: - Session pinning

  const selectSession = useCallback(
    (sessionId: string | undefined) => {
      if (sessionId === facts.current.pinnedSessionId) {
        return;
      }
      facts.current.pinnedSessionId = sessionId;
      setSelectedSessionId(sessionId);
      // The setter kicks a refresh so the status card's point count follows the selection.
      void refresh();
    },
    [refresh]
  );

  const resolvedSessionId =
    selectedSessionId ??
    (state.kind === 'loaded' ? state.value.sessionId : undefined);

  // MARK: - Sync configuration

  /// Wires the uploader, raises the badge and writes the choice down.
  ///
  /// Returns the error text on a bridge fault and `undefined` on success, so the screen that
  /// pressed Configure can say what went wrong without this owning a second result field.
  const configureSync = useCallback(
    async (options: SyncOptions): Promise<string | undefined> => {
      const config: SyncConfig = {
        url: options.url,
        method: 'POST',
        autoSync: options.autoSync,
        batchSize: 100,
        extraParams: {
          device_id: `${await DeviceInfo.getDeviceName()}-${await DeviceInfo.getUniqueId()}`,
          ...(resolvedSessionId ? { session_id: resolvedSessionId } : {}),
        },
        ...(options.bearerToken
          ? { headers: { Authorization: `Bearer ${options.bearerToken}` } }
          : {}),
        // The two network gates are NOT unified: "any connectivity" and "unmetered only" are
        // different policies, so each sits in its own platform namespace and neither is collapsed.
        ios: { requiresNetworkConnectivity: true },
        android: {
          requiresUnmeteredNetwork: false,
          onAuthExpired: options.keepTrackingOn401
            ? 'pauseUploadsKeepTracking'
            : 'stopTrackingAndClear',
        },
      };
      try {
        await TrackerSync.configure(config);
      } catch (error) {
        // A bridge fault, not a domain failure: an unparseable URL rejects rather than resolving
        // ok:false. Nothing is remembered, because nothing was applied.
        return String(error);
      }
      syncConfiguration.current = options;
      syncStorage.set(
        SYNC_CONFIG_KEY,
        JSON.stringify({
          url: options.url,
          autoSync: options.autoSync,
          keepTrackingOn401: options.keepTrackingOn401,
          needsToken: options.bearerToken !== undefined,
        })
      );
      setConfiguredSyncEndpoint(options.url);
      note(
        'SYNC',
        `configured endpoint=${options.url} autoSync=${options.autoSync} ` +
        `session=${resolvedSessionId ?? 'none'}`
      );
      return undefined;
    },
    [note, resolvedSessionId]
  );

  const clearSyncConfiguration = useCallback(() => {
    syncConfiguration.current = undefined;
    syncStorage.remove(SYNC_CONFIG_KEY);
    setConfiguredSyncEndpoint(undefined);
  }, []);

  /// A configuration applied before the app was killed is NOT still in force — the bridge takes a
  /// whole SyncConfig on each call and holds nothing across a process death — so the badge would
  /// lie if it were merely restored. This re-applies it for real, once, as soon as the SDK is up.
  ///
  /// Waits for `loaded` rather than firing on mount: configuring an uploader before ready() has
  /// built the runtime is the one ordering that has no reason to work.
  useEffect(() => {
    if (hasRestoredSync.current || state.kind !== 'loaded') {
      return;
    }
    hasRestoredSync.current = true;

    const saved = syncStorage.getString(SYNC_CONFIG_KEY);
    if (!saved) {
      return;
    }
    let restored: SyncOptions | undefined;
    try {
      const parsed = JSON.parse(saved) as Partial<SyncOptions> & {
        needsToken?: boolean;
      };
      if (parsed.needsToken) {
        note('SYNC', 'not restored — enter the token and press Configure');
        return;
      }
      restored =
        typeof parsed.url === 'string' && parsed.url !== ''
          ? {
              url: parsed.url,
              autoSync: parsed.autoSync !== false,
              keepTrackingOn401: parsed.keepTrackingOn401 === true,
            }
          : undefined;
    } catch {
      restored = undefined;
    }
    if (!restored) {
      syncStorage.remove(SYNC_CONFIG_KEY);
      return;
    }
    void configureSync(restored).then((error) => {
      if (error) {
        note('SYNC', `restore failed — ${error}`);
      }
    });
  }, [configureSync, note, state.kind]);

  /// extraParams cannot be patched — the bridge takes a whole SyncConfig — so a new session means
  /// re-applying whatever is in force with the new session_id. In the provider rather than in the
  /// Sync screen because a run started from Home changes the session with that screen closed.
  useEffect(() => {
    const inForce = syncConfiguration.current;
    if (!inForce) {
      return;
    }
    void configureSync(inForce);
    // The session id is the only trigger that belongs here; `configureSync` is rebuilt with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedSessionId]);

  const value = useMemo<TrackingContextValue>(
    () => ({
      state,
      sessions,
      log,
      captureLogSizeKB,
      selectedSessionId,
      selectSession,
      resolvedSessionId,
      snapToRoad,
      setSnapToRoad,
      showRawLayer,
      setShowRawLayer,
      configuredSyncEndpoint,
      configureSync,
      clearSyncConfiguration,
      alwaysRationale,
      dismissAlwaysRationale: () => setAlwaysRationale(undefined),
      refresh,
      refreshPermissions,
      loadSessions,
      start,
      stop,
      requestForeground,
      requestBackground,
      getBackgroundRequest,
      requestMotion,
      requestActivityRecognition,
      requestNotification,
      shouldStopAsking,
      openAppSettings,
      openOemBackgroundSettings,
      shareCaptureLog,
      clearCaptureLog,
      dumpSession,
      showCurrentLocation,
      note,
    }),
    [
      alwaysRationale,
      captureLogSizeKB,
      clearCaptureLog,
      clearSyncConfiguration,
      configureSync,
      configuredSyncEndpoint,
      dumpSession,
      getBackgroundRequest,
      loadSessions,
      log,
      note,
      openAppSettings,
      openOemBackgroundSettings,
      refresh,
      refreshPermissions,
      requestActivityRecognition,
      requestBackground,
      requestForeground,
      requestMotion,
      requestNotification,
      resolvedSessionId,
      selectSession,
      selectedSessionId,
      sessions,
      shareCaptureLog,
      shouldStopAsking,
      showCurrentLocation,
      showRawLayer,
      snapToRoad,
      start,
      state,
      stop,
    ]
  );

  return (
    <TrackingContext.Provider value={value}>
      {children}
    </TrackingContext.Provider>
  );
}
