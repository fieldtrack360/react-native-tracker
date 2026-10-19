// The event union. One subscription carries a 22-case discriminated union; typed so
// an exhaustive `switch` is checkable. Six cases never fire on one platform — documented so no
// host builds a liveness assumption on a signal that will not arrive. (`geofenceAdded` /
// `geofenceRemoved` USED to be two more; they reach iOS as of the 1.0.0 rebuild at b4afe5ba.)
import type { ActivityType, MotionState } from './enums';
import type { ErrorCode } from './errors';
import type { FixDecision, TrackPoint } from './location';
import type {
  BatteryInfo,
  IntegrityReport,
  LicenseInfo,
  PowerReport,
  ProviderState,
} from './state';
import type { TrackSession } from './location';
import type { Geofence, GeofenceCrossing } from './geofence';

export type TrackerEvent =
  | { type: 'location'; point: TrackPoint }
  | { type: 'locationRejected'; decision: FixDecision }
  | { type: 'motionChange'; state: MotionState; point: TrackPoint | null }
  | { type: 'activityChange'; activity: ActivityType; confidence: number }
  | { type: 'enabledChange'; enabled: boolean }
  // `previous` is ANDROID-ONLY and arrives from SDK 1.0.10; on iOS, and on an older Android pin,
  // it is absent. It is the state this one replaced, and it is here so a host can tell WHICH field
  // moved without keeping its own copy — a GPS provider toggle behind an unchanged master switch
  // emits nothing else, and without it that is indistinguishable from a power-save flip.
  //
  // Absent is NOT "nothing moved": it is also what the first observation after the monitor starts
  // carries, because the initial `ProviderState` is a constructor default rather than anything the
  // device reported, and diffing against it would announce a GPS toggle and a permission grant on
  // every launch.
  | { type: 'providerChange'; state: ProviderState; previous?: ProviderState }
  | { type: 'heartbeat'; atMs: number }
  | { type: 'powerSaveChange'; enabled: boolean }
  | { type: 'sessionInterrupted'; session: TrackSession }
  | { type: 'diagnostic'; message: string }
  | { type: 'error'; code: ErrorCode; message: string }
  | { type: 'geofenceEnter'; crossing: GeofenceCrossing }
  | { type: 'geofenceExit'; crossing: GeofenceCrossing }
  | { type: 'geofenceDwell'; crossing: GeofenceCrossing } // iOS only
  // BOTH platforms — iOS since the 1.0.0 rebuild at commit b4afe5ba. `geofence` is the fence as
  // it EXISTS, with the radius already clamped to what the OS will actually monitor, which is why
  // the whole fence is carried rather than just the id: it is the only place the clamped value is
  // reported back. Re-arming an existing id emits this again (the replacement is a new fence under
  // the same name). On iOS it is emitted after CoreLocation acknowledges the region, so
  // `geofences.list()` already sees it.
  | { type: 'geofenceAdded'; geofence: Geofence }
  // BOTH platforms. `removeAllGeofences` emits one of these PER fence, not one for the batch;
  // removing an unknown id emits nothing.
  | { type: 'geofenceRemoved'; geofenceId: string }
  | { type: 'batteryChange'; battery: BatteryInfo }
  | { type: 'licenseDeactivated'; status: string; reason: string | null } // iOS only
  // Android only. The device-integrity flag set CHANGED — this is a transition, not a per-check
  // heartbeat, so no event does not mean no findings. A `block`-policy finding also arrives as
  // `error` with `deviceIntegrityBlocked` and ends an in-flight session. Release builds only:
  // the whole layer is waived on a debuggable install, where `report.waived` is true.
  | { type: 'integrityChange'; report: IntegrityReport }
  // Android only (v1.0.1-alpha-08+). The online licence check returned a verdict it could
  // verify — shortly after each ready(), then every 12 h. NOT emitted when the network failed or
  // the response could not be verified, so its absence carries no information. This is the
  // Android analogue of the iOS-only `licenseDeactivated`, but it is not the same signal: this
  // one fires on every successful check including `active`, while iOS only speaks up to
  // deactivate. Do not write one handler that assumes both.
  | { type: 'licenseChecked'; info: LicenseInfo }
  // Android only (SDK 1.0.11). A battery report every `android.powerReportIntervalMin` minutes
  // (default 15; 0 disables) while a session is open. Also written to the SDK's session log.
  | { type: 'powerReport'; report: PowerReport }
  // iOS only. The app was force-quit (or otherwise silent) and capture resumed elsewhere: iOS
  // never relaunches a killed app for location events, so the span between the two ends was
  // never observed. Fires ONCE, on the first stored point after the silence, and only when the
  // quiet lasted >= 10 min AND resumed >= 250 m away. The matching `TrackSegment` has
  // `type: 'gap'` and contributes nothing to `TrackStats.totalDistanceMeters`;
  // `TrackPoint.odometerM` still credits the straight-line leg.
  | { type: 'trackingGap'; durationSec: number; distanceMeters: number }; // iOS only

export type TrackerEventType = TrackerEvent['type'];
