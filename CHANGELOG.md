# Changelog

All notable changes to `@fieldtrack360/react-native-tracker` are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries cover the **published plugin** only — the `example/` app is not part of the package and its
changes are not listed. Each release also pins the native SDKs it is built against; those pins are
listed because upgrading the plugin upgrades them.

## [1.0.22] — 2026-12-29

Pinned native SDKs: iOS **1.0.8** (`c8a0025`) · Android **1.0.12**

The Android pin moves. Code that builds against `1.0.21` still builds, but **two things need a look**:

- **Call `TrackerSync.android.clearConfiguration()` when a user signs out.** The Android SDK now keeps
  an encrypted copy of your sync config, `headers` included, on the device by default.
- **If you removed WorkManager's initializer from your manifest, your `Application` must implement
  `Configuration.Provider`.** The README said it was not needed. That was wrong: a scheduled job can
  crash the app at launch without it. See Android setup, step 3.

### Changed

- Native SDK pin: Android `1.0.11-alpha02` → `1.0.12`.
- **Android: the sync config is stored, encrypted (on by default).** Uploads now continue when Android
  kills the app and tracking comes back by itself. Set `android.persistConfig: false` to keep the
  credential off disk.
- **Android: phones without Google Play services now track.** With `providerType: 'fused'`, `start()`
  captures from Android's own providers and reports a `diagnostic`, where it used to return
  `playServicesUnavailable`. Set `android.providerFallback: false` for the old behaviour.
- **Android: `getCurrentLocation()` can return the last known fix**, at most 2 minutes old, when no
  fresh one arrives in time. Check `timeMs` where the position must be current.
- **Android: `ready()` can wait up to 5 seconds** when the stored licence verdict is revoked or expired,
  to ask whether it has been renewed. Every other `ready()` is unchanged.
- **Android: a 401 applies only to the credential it rejected.** If `configure()` replaced it while the
  upload was in flight, the upload is retried with the new one.
- **Android: `TrackerLaunch.ready(context)` creates the SDK on the calling thread**, so the SDK can
  initialise WorkManager in time for a host that is missing `Configuration.Provider`.

### Added

- **Android: `TrackerSync.android.clearConfiguration()`** — forgets the sync config and deletes the
  stored copy. Tracking and queued rows are untouched.
- **Android: `SyncConfig.android.persistConfig`** and **`SyncConfig.android.onAuthExpired`**
  (`'stopTrackingAndClear'`, the default, or `'pauseUploadsKeepTracking'`).
- **Android: `android.providerFallback`**, and `'platformFused'` in `LocationProviderType`.
- **Android: `Tracker.android.openOemBackgroundSettings()`** — opens the phone maker's autostart screen;
  resolves `false` when nothing opened.

### Fixed

- **Android: a batch of fixes delivered late is kept.** Fixes the phone held back while it slept were
  dropped after 60 s, which drew a straight line across the drive.
- **Android: a session killed mid-drive resumes at the driving cadence** instead of about one point a
  minute.
- **Android: road snapping works in release builds.** R8 had removed the OSRM call.
- **Android: a renewed licence works again** without reinstalling the app.

## [1.0.21] — 2026-12-17

Pinned native SDKs: iOS **1.0.8** (`c8a0025`) · Android **1.0.11-alpha02**

The Android pin moves. Nothing in an app's code that builds against `1.0.20` needs editing, but the
Android notification text changes by default while battery saver limits location — see below.

### Changed

- Native SDK pin: Android `1.0.11-alpha01` → `1.0.11-alpha02`.
- **Android: the notification warns about battery saver (on by default).** While battery saver
  turns GPS off or throttles location with the screen off, the ongoing notification's description
  is replaced by a warning, and a tap opens Battery Saver settings. **Your `notificationText` is
  replaced while it applies**; set `android.showBatterySaverWarning: false` to keep it. The SDK
  manifest adds a `<queries>` intent for `android.settings.BATTERY_SAVER_SETTINGS`; it merges into
  your app manifest.
- **Android: `Tracker.android.wake()` returns `'revived'` in one more case** — the service was up
  with nothing recording (an OEM kill whose sticky restart lost the capture) and the wake restarted
  capture. `'alive'` now means capture was running.
- **Android: a coarse first fix is held.** A session's first fix with accuracy at or worse than
  `accuracyRecoveryTrust` (25 m by default) is rejected with the new reason `Init Held` instead of
  becoming the track's origin, up to `maxHardRejectRun` (4) times. Where the first fixes are coarse,
  the first point arrives up to three fixes later.
- **Android: a parked device ignores other apps' location requests.** The parked tier's fastest
  interval now rises with its interval, so a parked phone no longer takes a fix (and a wake lock)
  every 30 s because another app asked for one. A move every wake path misses is noticed up to one
  parked interval later.
- **Android: the vehicular cadence ends after a standstill.** It now also drops once the device
  has stayed inside `stationaryRadiusM` for `stopTimeoutMin`, even when no fix or activity update
  reports the stop. The reported motion state is unchanged.

### Added

- **Android: `android.showBatterySaverWarning`, `android.batterySaverWarningText`,
  `android.batterySaverActionLabel`** — on/off and the wording of the warning above. All optional;
  absent keys keep the SDK defaults.
- `Init Held` in the documented `DecisionReason` vocabulary.
- **Android: `ProviderState.android.locationPowerSaveMode`** (`LocationPowerSaveMode`): what
  battery saver does to location — `noChange`, `gpsDisabledWhenScreenOff`,
  `allDisabledWhenScreenOff`, `foregroundOnly`, `throttleRequestsWhenScreenOff` or `unknown`.
  Bridged from the SDK's `ProviderState`, on `getState()`, `onProviderStateChange()` and the
  `providerChange` event. Lets an app tell a harmless battery saver from one that cuts screen-off
  tracking, and prompt the user in its own UI; the README shows opening Battery Saver settings
  with `Linking.sendIntent`.

### Fixed

- **Android: a silent location stream is rebuilt.** While `MOVING` or `STOP_PENDING`, the 60 s
  health tick re-registers the location request and forces a fix when the stream has delivered
  nothing for one interval plus the batch window plus 60 s, backing off 2, 4, 8 then 15 minutes.
- **Android: capture comes back after an OEM kill.** When a session is open and the service is up
  with no capture behind it, the health tick resumes capture, with retries backed off 1, 2, 4, 8 then
  every 15 minutes.

## [1.0.20] — 2026-10-19

Pinned native SDKs: iOS **1.0.8** (`c8a0025`) · Android **1.0.11-alpha01**

Both pins move. `Tracker.android.wake()` can resolve one new value; nothing in an app's code that
builds against `1.0.19` needs editing — but iOS now needs **Xcode 27.1+** (Swift 6.4): the iOS
`1.0.8` frameworks are built with Swift 6.4, and an older Xcode fails to read their module
interfaces (`error: expected '{' in enum`).

### Changed

- Native SDK pins: iOS `1.0.7` → `1.0.8` (`6353828` → `c8a0025`, all five XCFramework checksums
  re-recorded); Android `1.0.10-alpha10` → `1.0.11-alpha01`.
- **iOS: the licence revocation check**. The
  response signing key is unchanged and every failure of the call is still fail-open.
- **Android: idle ADAPTIVE sessions park.** After `stopTimeoutMin` without movement the cadence
  drops to a parked tier (every 5 min by default) until motion resumes.
- **Android: a tap-to-resume notification** is posted when the platform refuses the foreground
  service start for an open session (`FGS_START_REFUSED`). On by default.
- **Android: the SDK manifest adds `<queries>` entries** for OEM autostart and background-settings
  screens; they merge into your app manifest.

### Added

- **Android: `powerReport` event and `android.powerReportIntervalMin`.** The SDK now reports, every
  `powerReportIntervalMin` minutes of an open session (default 15; `0` disables), where the battery
  went: level and drain, screen-on time, and what the SDK itself spent (fixes, wake-lock time,
  one-shots, remote wakes, cadence tier). Bridged as `{ type: 'powerReport'; report: PowerReport }`
  on `onTrackerEvent()` and headless delivery. Also written to the SDK's session log.
- `WakeResult` gains `'locationOff'`: a session is open but location services are off, so nothing
  was started. Stop pushing that device until it next reports a point.

### Fixed

- **iOS: `getCurrentLocation()` works before `ready()`.** It used to fail with `notReady` in any
  process where `ready()` had not completed — a user who force-quit during a break could not end
  it. It is now gated on location authorization alone, returns `permissionDenied` when that is
  missing, never prompts, and does not store a fix taken before `ready()`.
- **iOS: an open one-shot circuit closes by itself.** After 60 s one trial attempt is let through;
  a successful `ready()` also closes it.

## [1.0.19] — 2026-10-05

Pinned native SDKs: iOS **1.0.7** (`6353828`) · Android **1.0.10-alpha10**

The Android pin moves. No API change; nothing in an app that builds against `1.0.18` needs editing.

### Changed

- Native SDK pins: Android `1.0.10-alpha09` → `1.0.10-alpha10`. iOS stays at `1.0.7` (`6353828`).

### Fixed

- **Android: no more false mock-location findings on Xiaomi MIUI/HyperOS.** OEM preinstalls such as
  `com.miui.screenrecorder` report the mock-location app-op as allowed with no mock app selected,
  and the integrity check counted them — under a blocking mock policy that refused `ready()`. The
  SDK now only considers packages that declare `ACCESS_MOCK_LOCATION`, the only ones Developer
  options can select.

## [1.0.18] — 2026-09-30

Pinned native SDKs: iOS **1.0.7** (`6353828`) · Android **1.0.10-alpha09**

The Android pin moves. No API change; nothing in an app that builds against `1.0.17` needs editing.

### Changed

- Native SDK pins: Android `1.0.10-alpha08` → `1.0.10-alpha09`. iOS stays at `1.0.7` (`6353828`).

### Fixed

- **Android: tracking comes back in seconds after a swipe from recents on MIUI, ColorOS, Funtouch
  and OxygenOS.** Those ROMs kill the process shortly after the swipe, and the service was restored
  only by the next heartbeat — field logs showed 15-to-55-minute gaps. The SDK now pulls the
  heartbeat forward to about 5 s when the task is removed during an active session, and emits a
  `diagnostic` event `"task removed from recents during an active session; fast restore armed"`.
  The restore is only that fast when the alarm is exact, which needs `SCHEDULE_EXACT_ALARM` in your
  own manifest (the SDK does not declare it); otherwise it lands at the next eligible moment. A swipe
  the ROM treats as a force stop cancels the alarm too — nothing recovers that until the app is
  opened.

## [1.0.17] — 2026-09-29

Pinned native SDKs: iOS **1.0.7** (`6353828`) · Android **1.0.10-alpha08**

The Android pin moves and one Android method is added for waking a frozen or dozing device from
your server. Nothing in an app that builds against `1.0.16` needs editing.

### Added

- **`Tracker.android.wake()`**, bridged to the Android SDK's new static `Tracker.wake(context)`.
  Call it from your FCM background handler on a high-priority, data-only message. Needs no
  `ready()` and is safe in a cold process. It forces a fix and an upload when the service is
  alive, restarts the service when a session is open without one, and otherwise does nothing — a
  wake never starts a session. Resolves a `WakeResult` (`alive`, `revived`, `refused`,
  `noSession`, `disabled`, `timedOut`). New exported type `WakeResult`. The package takes no
  Firebase dependency; the app owns FCM. Rejects `unsupportedOnPlatform` on iOS. See *Remote wake
  (FCM)* in the README for the server payload and when to send it.

### Changed

- Native SDK pins: Android `1.0.10-alpha07` → `1.0.10-alpha08`. iOS stays at `1.0.7` (`6353828`).
- Documented: do not reuse the stationary fence id (`fieldtrack-stationary`, or your
  `android.stationaryGeofenceId`) for a fence of your own — the SDK treats any fence under that id
  as its wake fence.

### Fixed

- **Android: leaving a stop no longer goes unnoticed after the SDK loses track of its stationary
  fence.** The fence could stay registered with Play Services after the SDK lost its record of it;
  the exit was dropped as `unknown_geofence:fieldtrack-stationary` and tracking stayed asleep while
  the user drove. The exit now wakes tracking whether or not the record exists.

## [1.0.16] — 2026-09-16

Pinned native SDKs: iOS **1.0.7** (`6353828`) · Android **1.0.10-alpha07**

Android-only pin bump. No API, type, or manifest change; nothing in an app that builds against
`1.0.15` needs editing.

### Changed

- Native SDK pins: Android `1.0.10-alpha06` → `1.0.10-alpha07`. iOS stays at `1.0.7` (`6353828`).

### Fixed

- **Android: the first session after a cold start no longer runs two capture pipelines.**
  `start()` launched the pipeline while the foreground service it had just started ran its own
  resume path on another thread; both saw an open session with no pipeline and both launched one.
  The result was duplicate location requests, duplicate fixes, `OUT_OF_ORDER`/`Burst` rejections
  and corrupted points on affected devices. `start()`, `stop()` and the service's resume path are
  now serialised; resume backs off instead of waiting while a start or stop is in flight.

## [1.0.15] — 2026-09-15

Pinned native SDKs: iOS **1.0.7** (`6353828`) · Android **1.0.10-alpha06**

The Android pin moves. Three Android methods are added for reading and fixing the battery policy
that stops background tracking on OEM builds, and the SDK closes two ways its foreground service
could be killed or lost around a start. Nothing in an app that builds against `1.0.14` needs
editing; one **manifest block is recommended** for every Android host — see *Changed*.

### Added

- **`Tracker.android.getBackgroundRestrictions()`**, bridged to the Android SDK's new
  `PermissionManager.backgroundRestrictions()`. Resolves `{ ignoringBatteryOptimizations,
  backgroundRestricted, standbyBucket, degraded }` and needs no permission. `degraded` is the SDK's
  own verdict — background-restricted, or standby bucket rare/restricted — carried across rather
  than recomputed in JS. Not holding the exemption is the normal state of almost every app and does
  not count as degraded. New exported type `BackgroundRestrictions`.

- **`Tracker.android.openBatteryOptimizationSettings()`** — opens the system battery-optimisation
  list. Needs no permission and always works. Resolves `true` once started.

- **`Tracker.android.requestBatteryOptimizationExemption()`** — the one-tap exemption dialog.
  Resolves **`false` and launches nothing** when the host manifest does not declare
  `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` or the exemption is already held (the SDK returns a null
  intent for both). The SDK still does not declare that permission: it is Play-policy reviewed and
  stays the host's decision. Fall back to `openBatteryOptimizationSettings()` on `false`.

  All three reject `unsupportedOnPlatform` on iOS.

### Changed

- **Android: recommended — remove WorkManager's `androidx.startup` initializer from your manifest.**
  README *Android setup*, step 3, has the block. WorkManager otherwise initialises on the main
  thread of every cold start, inside the ~10 s start-foreground deadline the tracking service is
  racing when the process is started cold to run it; overrunning that is a fatal
  `ForegroundServiceDidNotStartInTimeException` the SDK cannot catch. From this pin the SDK routes
  every WorkManager handle through its own accessor, which initialises WorkManager with the default
  configuration on first use, so **the SDK itself needs no `Configuration.Provider`**. That covers
  the SDK only: if your app or another library (e.g. Notifee) uses WorkManager, add the block
  together with a `Configuration.Provider` on your `Application`, or leave it out — without the
  provider those callers can hit `WorkManager is not initialized properly` before the SDK has
  initialised it. The SDK does not ship the removal in its own manifest for that reason.

- **Android: the `'device_location'` log entry carries the battery policy.** `data` gains
  `battery_optimised`, `background_restricted` and `standby_bucket`, each `null` when it could not
  be read. The entry escalates to `'warn'` when the state is degraded — never on the exemption
  alone — and names a restriction in its message. The same row now explains a session that started
  fine and stopped an hour later, not only one that never opened.

- Native SDK pins: Android `1.0.10-alpha04` → `1.0.10-alpha06`. iOS stays at `1.0.7` (`6353828`).
  (`1.0.10-alpha05` was never published as a working artifact: its release build failed R8 on the
  new WorkManager accessor, which `alpha06` keeps.)

### Fixed

- **Android: the tracking service's supervision no longer runs on the main thread.** It started
  inline inside `onStartCommand` and resumed on main for graph construction, Play Services and
  sensor registration, wake-lock acquisition and notification refreshes — time spent inside the
  windows the platform measures. It now runs on a background dispatcher; only `stopSelf` stays on
  main.

- **Android: a `stop()` that lands while a service start is still in flight no longer loses the
  session or trips the start-foreground deadline.** Starts and stops were not serialised, and
  tearing the service down before it promoted could leave an open session with no service and
  nothing that noticed. Stops in that window are now delivered as a queued stop command behind the
  pending start, and a `start()` that tears down a previous session first is kept on the direct
  route so its own start is not swallowed.

## [1.0.14] — 2026-09-10

Pinned native SDKs: iOS **1.0.7** (`6353828`) · Android **1.0.10-alpha04**

Both pins move. The Android one is the reason to read this: session logs are now **on by default**,
so a host that configures points and does nothing else starts uploading a diagnostic stream to a
second endpoint. One field is added to turn that off. The iOS change is a hostname and touches no
API.

### Added

- **`SyncConfig.android.syncLogs`** (default `true`), bridged to the Android SDK's new
  `SyncConfig.Builder.syncLogs(Boolean)`. Set it `false` to configure points with no log channel.
  Written to the builder only when the key is present on the wire, so an omitted value keeps the
  SDK's own default rather than one restated in the mapper. Android only — the iOS SDK has no
  session-log channel, so the field sits in the `android` block like the network gate.

- **Two SDK-written phases added to the `LifecyclePhase` union**, which had drifted from the SDK's
  own list. Neither is something a host passes to `logLifecycle()`; both arrive on `LogRecord`.
  - `'device_location'` (Android SDK `1.0.10-alpha04`) — the device's location permissions and
    providers, written on every start **attempt**. A `start()` refused at the permission gate opens
    no session, so this entry is filed against the device with a **null `sessionId`**, which is what
    makes "this phone never tracks" produce evidence at all. Level is `warn` whenever the state
    would stop or degrade tracking (permission missing or foreground-only, location services off,
    approximate accuracy, GPS off) so it survives the default `level: 'info'` on a fleet, and `info`
    otherwise. A granted start writes one line per session; a refused start writes every time, on
    purpose — three refusals in ten seconds is a user tapping Start against a permission that was
    never granted.
  - `'device_motion'` (Android SDK `1.0.10`) — the device's motion hardware, once per session. It
    explains a gap *inside* a session, where `'device_location'` explains a session that never
    opened. Present in the SDK since the `1.0.10` pin and missed by the union then.

### Changed

- **Android: the session-log channel is set up by `TrackerSync.configure()` itself.** It was
  opt-in through `TrackerSync.android.configureLogs()`; from Android SDK `1.0.10-alpha02` `configure()`
  derives the same channel — the origin of the points `url` plus `v1/logs/batch`, inheriting
  `device_id` from `extraParams` and reusing the points headers — unless `android.syncLogs` is
  `false`. **A backend serving points should expect log traffic from any host on this release that
  has not opted out.** Nothing in an app has to change to keep working; what changes is what the
  network does by default.

  Deriving the channel cannot fail a points config. With no `device_id` or an unparseable url the
  SDK logs why under `Tracker/TrackerSync` and points continue unaffected.

- **Android: `configureLogs()` is now an override, not the setup step, and it wins permanently.**
  Once called, later `configure()` calls leave the channel alone instead of re-deriving over it.
  Call it for a different endpoint, credential, `level` or interval. Unlike the derived default it
  still rejects an invalid config as `invalidConfig`.

- **Android: the SDK's own internal log output is recorded into the buffer**, with no `log()` call
  from JS — the licence verdict, a provider that went quiet, a worker that gave up.
  `LogSyncConfig.level` still decides what is kept: at the default `'info'` the SDK's warnings are
  kept and its commentary is not, and on a **debug** build `'debug'` captures everything, at several
  lines per fix.

  **In a release build only the warnings are available**, which is the slice that matters — the
  incident is never on a debug build. The SDK splits its own logging in two at `1.0.10-alpha04`:
  warnings ship in the release AAR and can be recorded there, while the per-fix commentary stays
  compiled out and is reachable only from a debug build. Setting `level: 'debug'` on a release build
  therefore does not resurrect it. (`1.0.10-alpha02` tried to keep everything and could not be
  published: retaining the strings tripped the SDK's own `verifyReleaseObfuscation` gate.)

- **iOS: the licence revocation check moves to `https://sdk.fieldtrack360.com/api/v1/verify`**, from
  `https://fieldtrack360-sdk.devstree.in/api/v1/verify`. The endpoint is a build constant in the SDK
  and was never configurable, so no app code changes. The response signing key is unchanged and
  still pinned in the binary, and the offline gate in `ready()` — the thing that actually licenses
  the app — is untouched. The check remains fail-open, so a host that cannot reach the new name
  keeps tracking. README's licence-portal links move to the same host.

- Native SDK pins: iOS `1.0.6` → `1.0.7` (`b73e640` → `6353828`, all five XCFramework checksums
  re-recorded). Android `1.0.10-alpha01` → `1.0.10-alpha04`.

## [1.0.13] — 2026-09-09

Pinned native SDKs: iOS **1.0.6** (`b73e640`) · Android **1.0.10-alpha01**

A native-pin release: no TypeScript, wire or mapper change, so nothing in an app that builds
against `1.0.12` needs editing. What moves is the Android SDK pin underneath it.

### Changed

- Native SDK pins: Android `1.0.10` → `1.0.10-alpha01`. iOS stays at `1.0.6` (`b73e640`).

## [1.0.12] — 2026-09-08

Pinned native SDKs: iOS **1.0.6** (`b73e640`) · Android **1.0.10**

Both SDKs move, and the iOS one is the reason this release is not optional. iOS `1.0.6` fixes a
crash that took the whole process down inside `ready()` on every React Native host, and it does so
by splitting the background-task registration out of `ready()` — so the bridge's launch hook had to
change with it. Android `1.0.10` is purely additive and brings a diagnostic channel, four config
fields and two snap bounds — nothing an app that builds against `1.0.11` has to edit.

### Fixed

- **iOS: registering background tasks can no longer end the app.** `TrackerLaunch.ready()` used to
  call `Tracker.shared.ready(config)` inside a `Task` and nothing else. `ready()` is `async` by
  necessity — it opens storage, resolves the persisted config and checks the licence — so every
  `await` in it is a point at which launch can finish first, and a `BGTaskScheduler.register` after
  launch raises `NSInternalInconsistencyException`. That is an Objective-C exception, not a Swift
  error: `do`/`catch` could not see it, `try?` could not absorb it, and it unwound through Swift
  frames into `std::terminate`. Every RN host was exposed, because the bridge module is not built
  until JavaScript first calls into it.

  `TrackerLaunch.ready()` now calls `Tracker.shared.registerBackgroundTasks()` and
  `SyncEngine.shared.registerBackgroundTasks()` synchronously first — both resolve nothing, open no
  database and return immediately — and then does what it did before. **No host code changes**: the
  AppDelegate line is the same one. A host with its own AppDelegate that does not route through
  `TrackerLaunch.ready()` must call both itself, as the first statement of
  `didFinishLaunchingWithOptions`.

### Added

- **`backgroundTasksNotRegistered` joins the `ErrorCode` union (33 values), iOS-only.** Reported
  when a launch handler could not be installed, with a message that distinguishes the two causes —
  an identifier missing from `BGTaskSchedulerPermittedIdentifiers`, or a registration that ran after
  launch. Tracking is unaffected either way; what is lost is the advisory 15-minute backstop. In a
  DEBUG build `ready()` now fails outright so the mistake cannot reach a release.

- **Session logs — `TrackerSync.android.*`, Android only.** A second diagnostic channel with its
  own endpoint, its own database file (`fieldtrack-logs-<package>.db`) and its own worker: points
  answer *where the device was*, this answers *why there is nothing there*. Off by default.
  `configureLogs(config?)`, `disableLogSync()`, `log()`, `logLifecycle()`, `getLogs()`,
  `pendingLogCount()`, `syncLogsNow()`, `requestLogSync()`, `logStatus()`, `onLogEvent()`, plus the
  `LogSyncConfig` / `LogRecord` / `LogSyncResult` / `LogLevel` / `LogType` / `LifecyclePhase` types.

  Called with no argument, `configureLogs()` **follows the points endpoint** — the origin of the
  `SyncConfig` in force plus `v1/logs/batch`, inheriting its `device_id` and headers. The separate
  database is what makes a credential failure on the log endpoint structurally unable to reach a
  stored point. Its failure policy is the deliberate inverse of the points channel in two places: a
  permanently-rejected batch is dropped rather than retried forever, and a refusal of the channel
  itself (401/403, or 404/405/501) halts shipping while keeping the buffer. `syncLogsNow()`
  therefore has its own four cases — `shipped` / `empty` / `retry` / `rejected` — which are NOT
  `syncNow()`'s four. The iOS SDK has no counterpart, so every method rejects
  `unsupportedOnPlatform` there.

- **Three Android config fields (Android SDK 1.0.10):** `android.waitForAccurateLocation`,
  `android.aggressiveOemProfile`, `android.serviceHeartbeatMin` — plus `deliveryStalenessMs`, which
  is flat rather than namespaced and was already on the wire, but only started doing anything at
  this pin.

  The first two are the latency-over-battery trade for hardware whose background tracking is *late*
  rather than absent; `aggressiveOemProfile` is a preset (`maxUpdateDelayMs = 0`,
  `waitForAccurateLocation = false`, `wakeLockMs` doubled) applied **before** your own keys in the
  same block, so anything you also send still wins. `serviceHeartbeatMin` is an `AlarmManager`
  service-revival chain — the one revival path that is not a `WorkManager` job, and therefore the
  one that still runs on a MIUI/HyperOS app left at *Restricted*, where the others do not run at
  all. `deliveryStalenessMs` was already on the wire but was read by nothing until this SDK; it is
  a diagnostic and never a gate, because OS batching makes late delivery the normal case and
  dropping late fixes is a defect this SDK already fixed once.

- **`TrackOptions.android.snapMaxDetourFactor` / `.snapBridgeFlatM` (Android SDK 1.0.10).** Bounds
  on the road geometry *injected between* two snapped fixes — a different and larger claim than
  `snapMaxOffRoadM`'s "may this point be moved onto the road": a wrong point is metres wrong, a
  wrong span is a confident line down streets nobody drove. Defaults 2.5 and 200 m; `Infinity` on
  the factor restores the unbounded behaviour. `TrackOptions` is no longer identical on both
  platforms — iOS has no counterpart to either, and ignores them rather than erroring.

- **`providerChange` gained an optional `previous: ProviderState` (Android only).** The state this
  one replaced, carried so a host can tell *which* field moved without keeping its own copy: a GPS
  provider toggle behind an unchanged master switch emits nothing else, and without it that is
  indistinguishable from a power-save flip. Absent on the first observation after the monitor
  starts — the initial `ProviderState` is a constructor default rather than anything the device
  reported — so absent is not "nothing moved".

- **`Accuracy Bridge` joins the Android decision-reason vocabulary** (a *store* reason, not a
  reject one): a run of unconditional accuracy rejections had gone on long enough that dropping one
  more would draw a straight chord across the route, so a coarse-but-reachable fix is admitted
  instead. `Corner Anchor` and `Stillness Veto` were already in `1.0.9` and are documented here for
  the first time.

### Changed

- Native SDK pins: iOS `1.0.5` → `1.0.6` (`e9000e4` → `b73e640`, all five XCFramework checksums
  re-recorded). Android `1.0.9-alpha01` → `1.0.10`. The `okhttp-urlconnection` constraint that
  `1.0.9` added — the fix behind the `1.0.11` release — is still published by `1.0.10`.

## [1.0.11] — 2026-09-04

Pinned native SDKs: iOS **1.0.5** (`e9000e4`) · Android **1.0.9-alpha01**

A native-pin release: no TypeScript, wire or mapper change, so nothing in an app that builds
against `1.0.9` needs editing. What moves is the Android SDK pin underneath it.

### Changed

- Native SDK pins: Android `1.0.9` → `1.0.9-alpha01`. iOS stays at `1.0.5` (`e9000e4`).

## [1.0.10] — 2026-09-03

Pinned native SDKs: iOS **1.0.5** (`e9000e4`) · Android **1.0.9**

A native-pin release: no TypeScript, wire or mapper change, so nothing in an app that builds
against `1.0.9` needs editing. What moves is the Android SDK underneath it.

### Changed

- Native SDK pins: Android `1.0.8-alpha01` → `1.0.9`. iOS stays at `1.0.5` (`e9000e4`).
- **An Android build no longer crashes on its first cookie-bearing request.** `fieldtrack-core`
  links OkHttp 5 for the licence check, and OkHttp 5 deleted the internal class
  `okhttp3.internal.Util`. Gradle's conflict resolution raises the `okhttp` module and nothing
  else, so the `okhttp-urlconnection` 4.x that React Native brings for its cookie jar stayed
  where it was — and that version's `JavaNetCookieJar` calls the deleted class, taking the app
  down on a stack that names no FieldTrack code:

  ```
  java.lang.NoClassDefFoundError: Failed resolution of: Lokhttp3/internal/Util;
      at okhttp3.JavaNetCookieJar.decodeHeaderAsJavaNetCookies(JavaNetCookieJar.kt:81)
      at com.facebook.react.modules.network.ReactCookieJarContainer.loadForRequest
  ```

  Android SDK `1.0.9` publishes a dependency *constraint* — not a dependency — that pulls
  `okhttp-urlconnection` up to the same version as the core jar. It adds nothing to the AAR and
  is inert in a host that never had that artifact. The version is `required`, not `strictly`: a
  host may move the whole OkHttp family past the pin, only never split it. **A host whose own
  build forces OkHttp versions — React Native's Gradle plugin can — still has to align the two
  artifacts on its own side.** This plugin's `okhttp:5.1.0` declaration in `android/build.gradle`
  is unchanged.
- Nothing else moves. The rest of the Android SDK's diff over `1.0.8-alpha01` is documentation
  and R8 consumer-rule comments; the desk-drift and `motionState` fixes listed under
  [1.0.9](#109--2026-09-01) shipped in `1.0.8-alpha01` and are already in the previous release.

## [1.0.9] — 2026-09-01

Pinned native SDKs: iOS **1.0.5** (`e9000e4`) · Android **1.0.8-alpha01**

A native-pin release: no TypeScript, wire or mapper change, so nothing in an app that builds
against `1.0.8` needs editing. What moves is the Android SDK underneath it.

### Changed

- Native SDK pins: Android `1.0.8` → `1.0.8-alpha01`. iOS stays at `1.0.5` (`e9000e4`).
- **A parked phone stops storing points.** Two independent holes in the Android net-displacement
  departure ladder let a device on a desk log a track:
  - One centroid hop could latch `movingMode` on net displacement alone, and that switches the
    whole ladder off until settle detection unwinds it — so a 160 m Wi-Fi hop bought a licence
    for every hop after it, stored as `Vehicular`. The shortcut now also needs the GNSS chip to
    report some motion. A speed bar could not have caught this: the delta runs from the last
    *stored* point, so 160 m across 60 s computes as an unremarkable 2.6 m/s.
  - The departure tally survived the drift back to the anchor, so two hops minutes apart
    satisfied a ladder written to require two *consecutive* advancing fixes. A rejected fix back
    inside the origin radius now clears an unlatched tally; a real pause at a crossing keeps its
    high-water mark.
  - Measured: a 20-fix desk replay went from 11 stored points to 1 (the session's unconditional
    initial fix).
- **`FixDecision.motionState` is real.** It had no writer in the Android SDK and was stamped
  `STOPPED` onto every decision and raw-point row, so the first column a drift investigation
  reaches for read the same on a motorway as on a desk. It stays a log field — no gate reads it.
- The Android SDK adds `MotionConfig.suppressWhileStationary` and `MotionConfig.stillnessEscapeMin`
  — an accelerometer veto that drops points only stationary drift explains, off by default.
  **Not surfaced by this plugin**; the `motion` config block is unchanged. The existing
  `useAccelerometerVeto` key is a different, pre-existing switch and is untouched.
- The Android SDK now documents `stopOnStationary` and `disableStopDetection` as declared but
  never read — nothing in the SDK consumes either. This plugin still accepts both keys and still
  maps them; they have no effect on Android and did not before this release either.

## [1.0.8] — 2026-08-31

Pinned native SDKs: iOS **1.0.5** (`e9000e4`) · Android **1.0.8**

A native-pin release: no TypeScript, wire or mapper change, so nothing in an app that builds
against `1.0.7` needs editing. What moves is the Android SDK underneath it.

### Changed

- Native SDK pins: Android `1.0.7-alpha5` → `1.0.8`. iOS stays at `1.0.5` (`e9000e4`).
- **The offline drain actually drains.** The reconnect path enqueues with `REPLACE`; `KEEP` did
  nothing while a request already sat in backoff — which is what `ENQUEUED` looks like — so a
  validated reconnection was noticed and then discarded, and the backlog waited out a backoff
  already grown to minutes on a flaky link.
- **Non-failures stop consuming retry attempts.** `already draining`, `sync not configured` and
  `no transport` each grew the linear backoff for every genuine failure after them; all three now
  report success.
- **A reconnection is deferred rather than dropped.** A rising edge suppressed by the 15 s cooldown
  is re-checked at the end of it, so a network that flaps and then settles inside the window still
  produces exactly one drain instead of none.
- **The upload queue is FIFO again across a reboot.** It ordered on `elapsedRealtimeNanos`, which
  restarts at zero on reboot, so a backlog spanning one sorted its whole post-reboot tail to the
  front — and that query has no session filter, so it shuffled every unsent session at once. It
  now orders by insertion.
- **`TrackerState.isTracking` / `.isCapturing` / `.currentSessionId` survive a process death.**
  Capture resumed from inside the service set none of them, so a host read `isTracking: false`
  while the SDK was recording. The foreground service also renews its wake lock.
- The Android SDK adds `SyncConfig.includePointSessionId` (a per-row `session_id` on uploaded
  points). **Not surfaced by this plugin** — `sync.android` is unchanged.

## [1.0.7] — 2026-08-31

Pinned native SDKs: iOS **1.0.5** (`e9000e4`) · Android **1.0.7-alpha5**

### Added

- **`android.showSyncStatusInNotification`, `android.syncNotificationSubText`,
  `android.syncNotificationText`** — the foreground-service notification can carry a live
  upload-queue readout: `{pending}` rows not yet uploaded and `{age}` since the last confirmed
  upload, refreshed on the `watchdogIntervalMs` tick. Off by default and meant to stay off in a
  shipping app; it exists for the offline-drain test that cannot be run from inside the app,
  because launching the app is itself a drain trigger. `notificationTitle` is never replaced —
  the status occupies the subtitle and description only. A blank `syncNotificationSubText`, or a
  blank `syncNotificationText` while the flag is on, fails `ready()` with `invalidConfig`.
- **`TrackerState.android.motionQuality` / `.effectiveTrackingMode`** — Android only, absent on
  iOS. `effectiveTrackingMode` is the mode actually in force, which is not always the configured
  one: on `motionQuality: 'poor'` the SDK rewrites the mode to `'continuous'`, and nothing else
  exposed the resolved config. The `motionDetectionDegraded` event announced the same thing but is
  emitted inside `ready()` on a replay-free stream, so a host collecting afterwards never saw it.

### Changed

- Native SDK pins: Android `1.0.7-alpha4` → `1.0.7-alpha5`. iOS stays at `1.0.5` (`e9000e4`).
  The Android bump also carries offline-sync and service-wakeup fixes and a motion-hardware
  fallback, none of which change the plugin's wire surface.

## [1.0.6] — 2026-08-27

Pinned native SDKs: iOS **1.0.5** (`e9000e4`) · Android **1.0.7-alpha4**

The geofence surface stops being two different APIs. Every gap this release closes was an iOS
limitation the wire had frozen into its own shape — event labels, time windows, a delete that could
not count — and all three are native now.

### Changed — action required

- **`Geofence.android.onEnterEvent` / `.onExitEvent` are now flat `onEnterEvent` / `onExitEvent`.**
  iOS `1.0.5` gave fences the same two fields, so they stop being an Android-only namespace. The
  old sub-object is **removed, not deprecated**, and is not read as a fallback: a fence still
  passing `android: { … }` loses its labels silently and Android falls back to its derived
  `<id>_enter` / `<id>_exit`. Move the two keys up one level.

  They stay optional on both, and read back differently: iOS omits a label it was not given,
  Android always returns one because its native model refuses null.
- **`config.android.useSignificantMotion` is now flat `useSignificantMotion`**, for the same reason:
  iOS `1.0.5` has a physical wake out of stationary of its own. Unnormalized — Android's is the
  hardware significant-motion sensor, iOS's is the pedometer with an accelerometer fallback — and
  the iOS fallback's thresholds live in `ios.significantMotion*`. Default **true** on both.

Both are wire-key removals in a patch release. Nothing else in the plugin API moves.

### Added

- **`GeofenceCrossing.eventName`** — the fence's label for the direction that fired, on stored
  crossings from `getEvents()` and on live geofence events. Both platforms carried it natively and
  the wire dropped it; iOS leaves it absent on a `dwell` (a dwell is not a crossing) and on a fence
  added without labels.
- **`getEvents({ fromMs, toMs })` is honoured on iOS.** The window reached Android and was dropped
  on the floor on iOS, which had no native parameter for it until `1.0.5`. A host filtering by time
  was reading unfiltered results on one platform.
- **`deleteEvents(geofenceId?, window?)`** takes the same `{ fromMs, toMs }` window, so a retention
  sweep can prune a range instead of everything. Both arguments fold into one object on the wire.
- **Config keys for the pinned SDKs' new behaviour.** Flat, both platforms: `cornerAnchorCapture`,
  `useGyroTurnPrediction`, `useSignificantMotion`. Under `ios`, with no Android counterpart:
  `stationaryAccuracy`, `speedAdaptiveCadence` + `targetSpacingM` / `minIntervalMs` /
  `maxIntervalMs`, `significantMotionSteps` / `significantMotionAccelG` /
  `significantMotionAccelSustainMs`, and `stationaryGeofenceId` / `stationaryGeofenceOnExitEvent`.

  The stationary fence's identity is deliberately **not** flat: iOS validates that the identifier
  carries the reserved `tracker-stationary` prefix, Android's default carries a different one and
  it only refuses a blank, so no single value would be legal on both. `android.stationaryGeofenceId`
  and its two labels are unchanged; iOS has no enter label, because the region is armed
  `notifyOnEntry = false`.

### Fixed

- **`deleteEvents()` no longer over-reports on iOS.** The count came from a separate read taken
  before the delete, so a crossing landing between the two was counted and not deleted. The native
  delete returns its own count as of iOS `1.0.5`.
- **`geofences.get(id)` on iOS reads the one fence** instead of listing all of them and filtering.
- **The Android pin actually moves to `1.0.7-alpha4`.** `1.0.5` announced the bump in its changelog
  but left `package.json` on `1.0.7-alpha2`, so the published plugin built against the older SDK.

### Changed

- Native SDK pins: iOS tag `1.0.4` → `1.0.5` (`a09f653` → `e9000e4`, all five XCFramework checksums
  re-recorded); Android `1.0.7-alpha2` → `1.0.7-alpha4`.
- `ErrorCode`: `geofenceRegistrationFailed`, `geofenceRemovalFailed` and `geofenceLimitReached`
  move from Android-only to shared — the iOS enum gained all three. Documentation only; the union
  is unchanged, so no host code has to change.
- iOS behaviour that arrives with the pin and needs no config: bearing capture at 30° (was 40°),
  corner anchors, gyroscope turn prediction and the physical stationary wake, all on by default —
  Android's `1.0.7-alpha4` defaults match. Tracks carry more points through curves and junctions.
  Set `cornerAnchorCapture: false` with `bearingChangeCaptureDeg: 40` to restore the old drawing.
- **iOS `ready()` now refuses an inverted cadence ladder.** `adaptiveCadence` on with
  `vehicularIntervalMs` slower than `intervalMs` resolves `{ ok:false, code:'invalidConfig' }`
  naming both values, and configures nothing — sampling fastest while parked was silent before.
  A host that lowered `intervalMs` below the 12 s vehicular default must lower
  `vehicularIntervalMs` to match, or set `ios.speedAdaptiveCadence` and let speed decide.

## [1.0.5] — 2026-08-27

Pinned native SDKs: iOS **1.0.4** (`a09f653`) · Android **1.0.7-alpha4**

### Changed

- Native SDK pins: Android `1.0.7-alpha2` → `1.0.7-alpha4`. iOS stays at `1.0.4` (`a09f653`,
  checksums unchanged). No plugin API, wire-shape or config-key change.

## [1.0.4] — 2026-08-26

Pinned native SDKs: iOS **1.0.4** (`a09f653`) · Android **1.0.7-alpha2**

### Changed

- Native SDK pins: Android `1.0.7-alpha1` → `1.0.7-alpha2`; iOS tag `1.0.2` → `1.0.4`
  (`9a5e9ce` → `a09f653`, all five XCFramework checksums re-recorded). No plugin API, wire-shape or
  config-key change.

## [1.0.3] — 2026-08-25

Pinned native SDKs: iOS **1.0.2** (`9a5e9ce`) · Android **1.0.7-alpha1**

### Added

- **Android Headless JS event delivery.** `registerHeadlessTask(task)` receives tracker events in a
  process the OS restarted **without a UI** — after a reboot or a low-memory kill — where
  `onTrackerEvent()` has no live subscriber to deliver to. The handler gets
  `{ name, params }`, where `params` is the same wire `TrackerEvent` `onTrackerEvent()` delivers and
  `name` is its `type` lifted out. Exported from the package root and on the `Tracker` object;
  `HEADLESS_TASK_KEY` and the `HeadlessEvent` type are exported alongside it.
  - New config flag `android.enableHeadless`. Requires `android.stopOnTerminate: false` — with the
    service torn down alongside the task there is nothing left to dispatch from.
  - `TrackerLaunch.ready(this)` in `MainApplication.onCreate` becomes **required** (it is optional
    otherwise): it is the only callback that runs in a UI-less process, and the event stream has
    `replay 0`.
  - `registerHeadlessTask()` must sit at the top level of `index.js` — a headless boot evaluates the
    bundle root and nothing else.
  - Native: `TrackerHeadlessDispatcher` (process-level collector, 64-deep drop-oldest queue),
    `TrackerHeadlessService` (`HeadlessJsTaskService`, 60 s task timeout), `TrackerHeadlessPrefs`
    (flags mirrored to `SharedPreferences`, since `Application.onCreate` runs before any JS). The
    service is declared in the library manifest, `exported="false"`.
  - Delivery is best-effort: suppressed while the app is on screen (the foreground path already
    delivers the same object), never after a force-stop, and a service start refused by Android's
    background-start rule leaves events queued for the next accepted start. SDK storage
    (`getPoints()`, `geofences.getEvents()`) remains the source of truth.
  - iOS: `registerHeadlessTask()` is a no-op and `enableHeadless` is ignored — React Native has no
    headless JS there.

### Changed

- Native SDK pins: Android `1.0.4` → `1.0.7-alpha1`; iOS tag `1.0.1` → `1.0.2` (all five
  XCFramework checksums updated).
- README: new "Headless events — Android only" section, `registerHeadlessTask` API row,
  `enableHeadless` config key, two headless troubleshooting rows, and an updated sync-vocabulary
  note.

### Fixed

- **Android sync events: `NetworkAvailable` no longer reaches JS.** Android SDK 1.0.6 added a
  `SyncEvent.NetworkAvailable` case that has no iOS counterpart. It is dropped in the bridge
  (`SyncMappers.syncEventMap` now returns `WritableMap?`; `subscribeSyncEvents` emits non-null only)
  rather than given a JS event type iOS could never emit. The drain it announces still reports its
  outcome through `httpResponse`. No wire-shape change — Android continues to forward `httpResponse`
  only.

## [1.0.2] — 2026-08-24

Pinned native SDKs: iOS **1.0.1** (`1ffc672`) · Android **1.0.4**

### Added

- **`sync.extraParams`** — a `Record<string, SyncParamValue>` merged into the **top level** of every
  upload body, beside the `location` array and before it, in insertion order. For what belongs to
  the request rather than to any point (tenant id, device label, API version) and that a header
  cannot carry. Static config, like `headers`. With none set the body is byte-identical to a build
  without the field, so it is additive and needs no backend change.
- **`SyncParamValue`** type — any JSON value; both SDKs keep the type on the wire (a number stays a
  number, nothing is stringified).

### Changed

- Native SDK pins: Android `1.0.1` → `1.0.4`; iOS tag `1.0.0` → `1.0.1`.

### Known platform divergence

- `location` is reserved (it is the batch itself) and both SDKs refuse it.
- `null` does not survive both crossings: iOS encodes JSON `null`; the Android SDK has no null
  value, so the Android mapper **drops** a null-valued key, and rejects a null **inside an array**
  as `invalidConfig` rather than renumbering the elements. Send a sentinel if the key must reach
  both bodies.
- Android caps nesting at 10 levels and rejects an unserializable value at `configure()` time,
  naming the key.

## [1.0.1] — 2026-08-21

Pinned native SDKs: iOS **1.0.0** (`b4afe5b`) · Android **1.0.1**

### Added

- **Battery monitoring.** `getBatteryInfo()` one-shot read, `onBatteryChange(cb)` stream, and
  `onBatteryThreshold(cb)` — a threshold-crossing wrapper over `onBatteryChange` emitting
  `BatteryThresholdCrossing`. Both platforms.
- **Android device integrity and license verification.** `Tracker.android.integrity()`,
  `checkIntegrity()`, `licenseInfo()`, `checkLicense()`, plus the `IntegrityPolicy`,
  `IntegritySignal`, `IntegrityFinding`, `IntegrityReport`, `LicenseStatus` and `LicenseInfo` types.
  New `android.security` config block (`enabled`, per-signal policies for `hooking`,
  `mockLocation`, `accessibility`, `developerMode`, `clock`, plus `accessibilityAllowlist`,
  `maxClockSkewMs`, `recheckIntervalMs`). Android-only — iOS ships no counterpart. Release-only:
  every probe is skipped on a debuggable host.
- **`'gap'` segment type** — `SegmentType` is now `'travel' | 'stop' | 'gap'`.
- **iOS tracking events and battery info** brought up to the Android surface.
- New error codes: `licenseRevoked`, `licenseExpired` (both platforms, both end tracking), plus the
  Android-only `oneShotBusy`, `oneShotCircuitOpen`, `fixRejected`, `deviceIntegrityBlocked`,
  `licenseUnknown`, `licensePackageMismatch`, `licenseSdkMismatch`.
- `android.baseUrl` config field (scheme + host for uploads; Android-only).
- Android-only `forbidden` sync result case — a 401 teardown, deliberately not folded onto
  `authExpired`; recover by calling `configure()` again with a credential allowed to write that
  endpoint.

### Changed

- **`onSyncEvent` is now cross-platform.** Both SDKs expose a sync event stream, so the function
  moved to `TrackerSync.onSyncEvent`. `TrackerSync.ios.onSyncEvent` remains as a **deprecated**
  alias for the same function. Vocabulary still diverges: `uploaded` / `retryScheduled` /
  `authExpired` are iOS-only; Android replays the last exchange to a new subscriber, iOS replays
  nothing.
- **Android toolchain floors lowered** so a stock React Native 0.81 host consumes the AARs without
  upgrading anything: Kotlin `2.4.10` → `2.1.20`, `compileSdk` `37` → `36` (Expo config plugin and
  `android/build.gradle` both). OkHttp pinned to `5.1.0` and `play-services-maps` to `19.2.0` to
  match the SDK's own pins rather than override them.
- Licence tokens are now injected from the environment at build time; the Expo config plugin's
  `iosLicense` / `androidLicense` props and the `TrackerLicense` Info.plist / manifest `meta-data`
  writers were **removed**. Pass the token via `TrackerConfig.license` from JS, or declare the key
  yourself.

### Removed

- `getCurrentLocation(options)` no longer takes options — the `feedIngestor` option was removed and
  the signature is now `getCurrentLocation(): Promise<TrackerResult<TrackFix>>`.
- `Tracker.ios.exportFixture(sessionId, name)`.

## [1.0.0] — 2026-08-19

Pinned native SDKs: iOS **1.0.0** · Android **1.0.0**

### Added

- Initial release. Background location tracking for React Native (CLI), New Architecture only
  (TurboModule + Fabric): lifecycle (`ready` / `start` / `stop`), sessions and points, geofences,
  activity and provider state, the upload (sync) engine, two native map components
  (`TrackMapView`, `LiveTrackMapView`), permissions, diagnostics, and an Expo config plugin.

[1.0.15]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.14...v1.0.15
[1.0.14]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.13...v1.0.14
[1.0.13]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.12...v1.0.13
[1.0.12]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.11...v1.0.12
[1.0.11]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.10...v1.0.11
[1.0.10]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.9...v1.0.10
[1.0.9]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.8...v1.0.9
[1.0.8]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.7...v1.0.8
[1.0.7]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.6...v1.0.7
[1.0.6]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.5...v1.0.6
[1.0.5]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.4...v1.0.5
[1.0.4]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.3...v1.0.4
[1.0.3]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/fieldtrack360/react-native-tracker/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/fieldtrack360/react-native-tracker/releases/tag/v1.0.0
