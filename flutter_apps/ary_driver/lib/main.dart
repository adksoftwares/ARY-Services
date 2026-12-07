import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import 'services/driver_api.dart';

void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await AryDriverApi.restoreSession();
  runApp(const AryDriverApp());
}

class AryDriverApp extends StatelessWidget {
  const AryDriverApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ARY Driver',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF15803D),
          primary: const Color(0xFF15803D),
        ),
        scaffoldBackgroundColor: const Color(0xFFF8FAFC),
      ),
      home: const DriverCockpitScreen(),
    );
  }
}

class DriverCockpitScreen extends StatefulWidget {
  const DriverCockpitScreen({super.key});

  @override
  State<DriverCockpitScreen> createState() => _DriverCockpitScreenState();
}

class _DriverCockpitScreenState extends State<DriverCockpitScreen> with WidgetsBindingObserver {
  final MapController _mapController = MapController();
  DateTime? _lastBackAt;
  bool _online = (AryDriverApi.cachedJobsData['presence'] is Map) &&
      (AryDriverApi.cachedJobsData['presence']['online'] == true);
  bool _busy = false;
  bool _foreground = true;
  bool _refreshingJobs = false;
  LatLng _driverCoords = const LatLng(7.2906, 80.6337);
  double _heading = 0;

  List<dynamic> _jobs = List<dynamic>.from((AryDriverApi.cachedJobsData['jobs'] as List<dynamic>?) ?? []);
  Map<String, dynamic>? _activeOffer;
  int _offerRemainingSec = 0;
  Timer? _offerTicker;
  Timer? _pollTimer;
  final Set<String> _busyJobIds = {};
  final Set<String> _hiddenJobIds = {};
  StreamSubscription<Position>? _gpsSub;
  DateTime _lastEmit = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (AryDriverApi.token != null && AryDriverApi.token!.isNotEmpty) {
      _connectDriverSystems();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && AryDriverApi.token != null && AryDriverApi.token!.isNotEmpty) {
      _refreshJobs();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _offerTicker?.cancel();
    _pollTimer?.cancel();
    _gpsSub?.cancel();
    AryDriverApi.disconnectSocket();
    super.dispose();
  }

  void _connectDriverSystems() {
    AryDriverApi.connectSocket(
      onNewOffer: (offer) {
        if (!mounted || offer is! Map) return;
        setState(() => _activeOffer = Map<String, dynamic>.from(offer));
        _startOfferCountdown();
        _refreshJobs();
      },
      onOfferCleared: (_) {
        if (mounted) setState(() => _activeOffer = null);
      },
      onOfferExpired: (_) {
        if (mounted) setState(() => _activeOffer = null);
      },
      onRideUpdated: (_) => _refreshJobs(),
    );
    _pollTimer?.cancel();
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (mounted && _foreground) _refreshJobs();
    });
    _refreshJobs();
  }

  void _startOfferCountdown() {
    _offerTicker?.cancel();
    _offerTicker = Timer.periodic(const Duration(milliseconds: 250), (_) {
      if (!mounted || _activeOffer == null) {
        _offerTicker?.cancel();
        return;
      }
      final expiresAt = (_activeOffer!['expiresAt'] as num?)?.toInt() ?? 0;
      final remainingMs = expiresAt - DateTime.now().millisecondsSinceEpoch;
      if (remainingMs <= 0) {
        setState(() {
          _activeOffer = null;
          _offerRemainingSec = 0;
        });
        _offerTicker?.cancel();
      } else {
        setState(() => _offerRemainingSec = (remainingMs / 1000).ceil());
      }
    });
  }

  Future<void> _refreshJobs() async {
    if (_refreshingJobs || AryDriverApi.token == null || AryDriverApi.token!.isEmpty) return;
    _refreshingJobs = true;
    try {
      final data = await AryDriverApi.fetchDriverJobs();
      if (!mounted) return;
      final pres = data['presence'] is Map
          ? Map<String, dynamic>.from(data['presence'] as Map)
          : null;
      setState(() {
        _jobs = (data['jobs'] as List<dynamic>?) ?? [];
        _online = pres?['online'] == true;
        if (data['activeOffer'] is Map) {
          _activeOffer = Map<String, dynamic>.from(data['activeOffer'] as Map);
          _startOfferCountdown();
        }
      });
    } catch (_) {
    } finally {
      _refreshingJobs = false;
    }
  }

  Future<void> _toggleOnline() async {
    if (AryDriverApi.token == null || AryDriverApi.token!.isEmpty) {
      await _showLoginSheet();
      return;
    }
    setState(() => _busy = true);
    try {
      if (_online) {
        await _gpsSub?.cancel();
        _gpsSub = null;
        await AryDriverApi.savePresence(online: false);
        if (mounted) setState(() => _online = false);
      } else {
        var perm = await Geolocator.checkPermission();
        if (perm == LocationPermission.denied) perm = await Geolocator.requestPermission();
        if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
          throw Exception('GPS permission required to go online.');
        }
        final lastKnown = await Geolocator.getLastKnownPosition();
        final pos = lastKnown ??
            await Geolocator.getCurrentPosition(
              locationSettings: const LocationSettings(accuracy: LocationAccuracy.medium, timeLimit: Duration(seconds: 4)),
            );
        _driverCoords = LatLng(pos.latitude, pos.longitude);
        _heading = pos.heading >= 0 ? pos.heading : 0;
        if (mounted) setState(() => _online = true);
        _mapController.move(_driverCoords, 15.0);
        _startGpsStream();
        await AryDriverApi.savePresence(
          online: true,
          lat: pos.latitude,
          lng: pos.longitude,
          heading: _heading,
          speedKmh: pos.speed >= 0 ? pos.speed * 3.6 : 0,
          accuracyM: pos.accuracy,
        );
        unawaited(_refreshJobs());
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _startGpsStream() {
    _gpsSub?.cancel();
    _gpsSub = Geolocator.getPositionStream(
      locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 5),
    ).listen((pos) {
      final now = DateTime.now();
      if (now.difference(_lastEmit).inSeconds < 3) return;
      _lastEmit = now;
      if (mounted) {
        setState(() {
          _driverCoords = LatLng(pos.latitude, pos.longitude);
          _heading = pos.heading >= 0 ? pos.heading : _heading;
        });
      }
      AryDriverApi.emitTelemetry(
        lat: pos.latitude,
        lng: pos.longitude,
        heading: _heading,
        speedKmh: pos.speed >= 0 ? pos.speed * 3.6 : 0,
        accuracyM: pos.accuracy,
      );
    });
  }

  Future<void> _showLoginSheet() async {
    bool isRegister = false;
    bool submitting = false;
    String? formError;
    String? formSuccess;
    final identCtrl = TextEditingController();
    final passCtrl = TextEditingController();
    final nameCtrl = TextEditingController();
    final phoneCtrl = TextEditingController();
    final locCtrl = TextEditingController();
    final nicCtrl = TextEditingController();
    final selectedServices = <String>{'ride', 'food_delivery', 'parcel_delivery'};

    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => Padding(
          padding: EdgeInsets.fromLTRB(20, 16, 20, MediaQuery.of(ctx).viewInsets.bottom + 24),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  isRegister ? 'Register · ARY Driver Partner' : 'Sign in · ARY Driver',
                  style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 12),
                SegmentedButton<bool>(
                  segments: const [
                    ButtonSegment(value: false, label: Text('Sign In')),
                    ButtonSegment(value: true, label: Text('Apply as Driver')),
                  ],
                  selected: {isRegister},
                  onSelectionChanged: submitting
                      ? null
                      : (sel) => setSheetState(() {
                            isRegister = sel.first;
                            formError = null;
                            formSuccess = null;
                          }),
                ),
                if (formError != null) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFFEF2F2),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0xFFFECACA)),
                    ),
                    child: Text(formError!, style: const TextStyle(color: Color(0xFFB91C1C), fontSize: 12.5, fontWeight: FontWeight.w600)),
                  ),
                ],
                if (formSuccess != null) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: const Color(0xFFECFDF5),
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: const Color(0xFFA7F3D0)),
                    ),
                    child: Text(formSuccess!, style: const TextStyle(color: Color(0xFF065F46), fontSize: 12.5, fontWeight: FontWeight.w600)),
                  ),
                ],
                const SizedBox(height: 12),
                if (!isRegister) ...[
                  TextField(controller: identCtrl, decoration: const InputDecoration(labelText: 'Phone (+94 / 07X) or Email', border: OutlineInputBorder())),
                  const SizedBox(height: 10),
                  TextField(controller: passCtrl, obscureText: true, decoration: const InputDecoration(labelText: 'Password', border: OutlineInputBorder())),
                ] else ...[
                  TextField(controller: nameCtrl, decoration: const InputDecoration(labelText: 'Full Name', border: OutlineInputBorder())),
                  const SizedBox(height: 8),
                  TextField(controller: phoneCtrl, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Mobile Number (e.g. 0771234567)', border: OutlineInputBorder())),
                  const SizedBox(height: 8),
                  _DistrictCityField(
                    controller: locCtrl,
                    labelText: 'Operating City / District (25 Districts)',
                  ),
                  const SizedBox(height: 8),
                  TextField(controller: nicCtrl, decoration: const InputDecoration(labelText: 'Sri Lankan NIC (9 digits+V or 12 digits)', border: OutlineInputBorder())),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    children: [
                      FilterChip(
                        label: const Text('Rides'),
                        selected: selectedServices.contains('ride'),
                        onSelected: (v) => setSheetState(() => v ? selectedServices.add('ride') : selectedServices.remove('ride')),
                      ),
                      FilterChip(
                        label: const Text('Food'),
                        selected: selectedServices.contains('food_delivery'),
                        onSelected: (v) => setSheetState(() => v ? selectedServices.add('food_delivery') : selectedServices.remove('food_delivery')),
                      ),
                      FilterChip(
                        label: const Text('Parcel'),
                        selected: selectedServices.contains('parcel_delivery'),
                        onSelected: (v) => setSheetState(() => v ? selectedServices.add('parcel_delivery') : selectedServices.remove('parcel_delivery')),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  TextField(controller: passCtrl, obscureText: true, decoration: const InputDecoration(labelText: 'Password (min 6 chars)', border: OutlineInputBorder())),
                ],
                const SizedBox(height: 14),
                ElevatedButton(
                  style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF15803D), foregroundColor: Colors.white, minimumSize: const Size.fromHeight(48)),
                  onPressed: submitting
                      ? null
                      : () async {
                          setSheetState(() {
                            submitting = true;
                            formError = null;
                            formSuccess = null;
                          });
                          try {
                            if (isRegister) {
                              final res = await AryDriverApi.registerDriver(
                                fullName: nameCtrl.text,
                                phone: phoneCtrl.text,
                                location: locCtrl.text,
                                nicNumber: nicCtrl.text,
                                driverServices: selectedServices.toList(),
                                password: passCtrl.text,
                              );
                              if (ctx.mounted) {
                                setSheetState(() {
                                  formSuccess = (res['message'] ?? 'Driver application submitted! Wait for Admin approval.').toString();
                                });
                              }
                            } else {
                              await AryDriverApi.login(identCtrl.text, passCtrl.text);
                              if (ctx.mounted) Navigator.pop(ctx);
                              _connectDriverSystems();
                            }
                          } catch (e) {
                            if (ctx.mounted) {
                              setSheetState(() => formError = e.toString().replaceFirst('Exception: ', ''));
                            }
                          } finally {
                            if (ctx.mounted) setSheetState(() => submitting = false);
                          }
                        },
                  child: submitting
                      ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                      : Text(isRegister ? 'Submit Driver Application' : 'Sign In to Cockpit', style: const TextStyle(fontWeight: FontWeight.w800)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Future<void> _promptPinDialog({
    required String title,
    required bool isCompletion,
    required String jobId,
    required String serviceType,
    double? expectedCash,
    String? pinHint,
  }) async {
    final pinCtrl = TextEditingController();
    String? pinError;
    bool verifying = false;
    await showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlg) => AlertDialog(
          title: Text(title),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                controller: pinCtrl,
                keyboardType: TextInputType.number,
                maxLength: 6,
                decoration: InputDecoration(
                  hintText: '6-digit PIN',
                  helperText: isCompletion && expectedCash != null
                      ? '${pinHint != null ? '$pinHint · ' : ''}Collect Cash: LKR ${expectedCash.toStringAsFixed(0)}'
                      : pinHint,
                  helperMaxLines: 2,
                ),
              ),
              if (pinError != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(pinError!, style: const TextStyle(color: Color(0xFFB91C1C), fontSize: 12.5, fontWeight: FontWeight.w600)),
                ),
            ],
          ),
          actions: [
            TextButton(onPressed: verifying ? null : () => Navigator.pop(ctx), child: const Text('Cancel')),
            ElevatedButton(
              onPressed: verifying
                  ? null
                  : () async {
                      final enteredPin = pinCtrl.text.trim();
                      if (enteredPin.length != 6) {
                        setDlg(() => pinError = 'Enter the 6-digit numeric PIN.');
                        return;
                      }
                      setDlg(() {
                        verifying = true;
                        pinError = null;
                      });
                      try {
                        if (isCompletion) {
                          if (expectedCash == null || expectedCash <= 0) {
                            throw Exception('Cash amount is unavailable for this job. Refresh trips first.');
                          }
                          await AryDriverApi.verifyDelivery(jobId, enteredPin, expectedCash);
                        } else {
                          await AryDriverApi.verifyPickup(jobId, enteredPin);
                        }
                        if (mounted) {
                          final nextStatus = isCompletion
                              ? (serviceType == 'ride' ? 'completed' : 'delivered')
                              : (serviceType == 'ride' ? 'in_progress' : 'picked_up');
                          setState(() {
                            _jobs = _jobs.map((raw) {
                              if (raw is Map && raw['id']?.toString() == jobId) {
                                return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': nextStatus};
                              }
                              return raw;
                            }).toList();
                          });
                        }
                        if (ctx.mounted) Navigator.pop(ctx);
                        unawaited(_refreshJobs());
                      } catch (e) {
                        if (ctx.mounted) {
                          setDlg(() {
                            pinError = e.toString().replaceFirst('Exception: ', '');
                            verifying = false;
                          });
                        }
                      }
                    },
              child: verifying ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Verify'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _promptCancelTripDialog(String jobId) async {
    final reasonCtrl = TextEditingController();
    String selectedQuick = '';
    bool cancelling = false;
    String? errMsg;
    const reasons = ['Traffic / road blocked', 'Vehicle issue', 'Customer unreachable'];
    await showDialog(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlg) => AlertDialog(
          title: const Text('Cancel Trip?'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text(
                'You can cancel before pickup PIN verification. The trip will be returned to the dispatch pool.',
                style: TextStyle(fontSize: 13, color: Colors.black54),
              ),
              const SizedBox(height: 10),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: reasons.map((r) {
                  final active = selectedQuick == r;
                  return ChoiceChip(
                    label: Text(r, style: const TextStyle(fontSize: 12)),
                    selected: active,
                    onSelected: cancelling
                        ? null
                        : (_) => setDlg(() {
                              selectedQuick = active ? '' : r;
                              reasonCtrl.text = selectedQuick;
                            }),
                  );
                }).toList(),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: reasonCtrl,
                enabled: !cancelling,
                decoration: const InputDecoration(
                  labelText: 'Reason (optional)',
                  hintText: 'Why are you cancelling?',
                  isDense: true,
                ),
              ),
              if (errMsg != null)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(errMsg!, style: const TextStyle(color: Color(0xFFB91C1C), fontSize: 12.5, fontWeight: FontWeight.w600)),
                ),
            ],
          ),
          actions: [
            TextButton(onPressed: cancelling ? null : () => Navigator.pop(ctx), child: const Text('Keep Trip')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: const Color(0xFFB91C1C)),
              onPressed: cancelling
                  ? null
                  : () async {
                      setDlg(() {
                        cancelling = true;
                        errMsg = null;
                      });
                      try {
                        await AryDriverApi.cancelJob(jobId, reason: reasonCtrl.text.trim());
                        if (ctx.mounted) Navigator.pop(ctx);
                        if (mounted) {
                          setState(() {
                            _hiddenJobIds.add(jobId);
                            _jobs = _jobs.where((j) => j is Map && j['id']?.toString() != jobId).toList();
                          });
                        }
                        unawaited(_refreshJobs());
                        if (mounted) {
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('Trip cancelled and removed from your list.')),
                          );
                        }
                      } catch (e) {
                        if (ctx.mounted) {
                          setDlg(() {
                            errMsg = e.toString().replaceFirst('Exception: ', '');
                            cancelling = false;
                          });
                        }
                      }
                    },
              child: cancelling
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : const Text('Cancel Trip'),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final signedIn = AryDriverApi.token != null && AryDriverApi.token!.isNotEmpty;
    const activeStatuses = {'assigned', 'accepted', 'arrived', 'arrived_pickup', 'picked_up', 'in_progress', 'in_transit'};
    Map<String, dynamic>? activeTrip;
    final available = <Map<String, dynamic>>[];
    for (final raw in _jobs) {
      if (raw is! Map) continue;
      final job = Map<String, dynamic>.from(raw);
      final jid = job['id']?.toString() ?? '';
      if (_hiddenJobIds.contains(jid) || const {'cancelled', 'failed_attempt', 'returned'}.contains(job['status'])) {
        continue;
      }
      if (activeStatuses.contains(job['status']) && activeTrip == null) {
        activeTrip = job;
      } else if ((job['status'] == 'requested' || job['status'] == 'broadcasted') && job['driverId'] == null) {
        available.add(job);
      }
    }

    final offerJob = _activeOffer?['job'] is Map
        ? Map<String, dynamic>.from(_activeOffer!['job'] as Map)
        : null;

    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        final now = DateTime.now();
        if (_lastBackAt != null && now.difference(_lastBackAt!).inMilliseconds < 2000) {
          SystemNavigator.pop();
          return;
        }
        _lastBackAt = now;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Press back again to exit ARY Driver'), duration: Duration(seconds: 2)),
        );
      },
      child: Scaffold(
      appBar: AppBar(
        backgroundColor: const Color(0xFF0F172A),
        foregroundColor: Colors.white,
        title: const Text('ARY Driver Cockpit', style: TextStyle(fontWeight: FontWeight.w800)),
        actions: [
          if (signedIn)
            IconButton(
              icon: const Icon(Icons.logout),
              onPressed: () async {
                await AryDriverApi.clearSession();
                setState(() {
                  _online = false;
                  _jobs = [];
                });
              },
            )
          else
            TextButton(
              onPressed: _showLoginSheet,
              child: const Text('Sign In', style: TextStyle(color: Color(0xFF86EFAC), fontWeight: FontWeight.w800)),
            ),
        ],
      ),
      body: Column(
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
            color: _online ? const Color(0xFF064E3B) : const Color(0xFF1E293B),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _online ? 'ONLINE · LIVE DISPATCH' : 'OFFLINE · SHIFT PAUSED',
                        style: TextStyle(
                          color: _online ? const Color(0xFF86EFAC) : Colors.white70,
                          fontWeight: FontWeight.w900,
                          fontSize: 12,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        _online ? 'Streaming 3s Socket.IO telemetry' : 'Tap Go Online to receive 15s offers',
                        style: const TextStyle(color: Colors.white, fontSize: 13),
                      ),
                    ],
                  ),
                ),
                ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(
                    backgroundColor: _online ? Colors.red.shade600 : const Color(0xFF22C55E),
                    foregroundColor: _online ? Colors.white : const Color(0xFF052E16),
                  ),
                  onPressed: _busy ? null : _toggleOnline,
                  icon: Icon(_online ? Icons.power_settings_new : Icons.play_arrow),
                  label: Text(_online ? 'Go Offline' : 'GO ONLINE', style: const TextStyle(fontWeight: FontWeight.w900)),
                ),
              ],
            ),
          ),
          Expanded(
            flex: 4,
            child: FlutterMap(
              mapController: _mapController,
              options: MapOptions(initialCenter: _driverCoords, initialZoom: 14.5),
              children: [
                TileLayer(
                  urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                  userAgentPackageName: 'com.aryservices.driver',
                ),
                MarkerLayer(
                  markers: [
                    Marker(
                      point: _driverCoords,
                      width: 42,
                      height: 42,
                      child: Transform.rotate(
                        angle: _heading * math.pi / 180,
                        child: Container(
                          decoration: BoxDecoration(
                            color: const Color(0xFF1D4ED8),
                            shape: BoxShape.circle,
                            border: Border.all(color: Colors.white, width: 3),
                          ),
                          child: const Icon(Icons.navigation, color: Colors.white, size: 22),
                        ),
                      ),
                    ),
                    if (activeTrip?['pickupLat'] is num && activeTrip?['pickupLng'] is num)
                      Marker(
                        point: LatLng((activeTrip!['pickupLat'] as num).toDouble(), (activeTrip['pickupLng'] as num).toDouble()),
                        width: 32,
                        height: 32,
                        child: Container(
                          decoration: BoxDecoration(color: const Color(0xFF15803D), shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 2)),
                          alignment: Alignment.center,
                          child: const Text('P', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900)),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
          if (offerJob != null && activeTrip == null)
            Container(
              margin: const EdgeInsets.all(12),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: const Color(0xFF064E3B),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: const Color(0xFF22C55E), width: 2),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text('PRIORITY OFFER · ${_offerRemainingSec}s', style: const TextStyle(color: Color(0xFF86EFAC), fontWeight: FontWeight.w900)),
                      Text('LKR ${offerJob['cashAmount'] ?? offerJob['estimatedFareLkr'] ?? 'Cash'}', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: 16)),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text('${offerJob['pickupAddress'] ?? ''} → ${offerJob['destinationAddress'] ?? ''}', style: const TextStyle(color: Colors.white)),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      OutlinedButton(
                        style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white38)),
                        onPressed: _busyJobIds.contains(offerJob['id'].toString())
                            ? null
                            : () {
                                final oid = offerJob['id'].toString();
                                setState(() {
                                  _hiddenJobIds.add(oid);
                                  _activeOffer = null;
                                  _jobs = _jobs.where((j) => j is Map && j['id']?.toString() != oid).toList();
                                });
                                unawaited(AryDriverApi.declineJob(oid).catchError((_) {}));
                              },
                        child: const Text('Decline'),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Builder(builder: (_) {
                          final oid = offerJob['id'].toString();
                          final claimBusy = _busyJobIds.contains(oid);
                          return ElevatedButton(
                            style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF22C55E), foregroundColor: const Color(0xFF052E16)),
                            onPressed: claimBusy
                                ? null
                                : () async {
                                    final messenger = ScaffoldMessenger.of(context);
                                    final prevOffer = _activeOffer;
                                    final prevJobs = List<dynamic>.from(_jobs);
                                    setState(() {
                                      _busyJobIds.add(oid);
                                      _activeOffer = null;
                                      _jobs = [
                                        <String, dynamic>{...offerJob, 'status': 'accepted', 'driverId': AryDriverApi.currentUser?['id'] ?? 'me'},
                                        ..._jobs.where((j) => j is Map && j['id']?.toString() != oid),
                                      ];
                                    });
                                    try {
                                      await AryDriverApi.claimJob(oid);
                                      unawaited(_refreshJobs());
                                    } catch (e) {
                                      if (mounted) {
                                        setState(() {
                                          _activeOffer = prevOffer;
                                          _jobs = prevJobs;
                                        });
                                        messenger.showSnackBar(
                                          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                        );
                                      }
                                    } finally {
                                      if (mounted) setState(() => _busyJobIds.remove(oid));
                                    }
                                  },
                            child: claimBusy
                                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                                : const Text('ACCEPT DISPATCH', style: TextStyle(fontWeight: FontWeight.w900)),
                          );
                        }),
                      ),
                    ],
                  ),
                ],
              ),
            )
          else if (activeTrip != null)
            Container(
              margin: const EdgeInsets.all(12),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(18), border: Border.all(color: const Color(0xFF15803D))),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text('ACTIVE TRIP · ${activeTrip['status'].toString().toUpperCase()}', style: const TextStyle(color: Color(0xFF15803D), fontWeight: FontWeight.w900)),
                  const SizedBox(height: 4),
                  if (activeTrip['orderReference'] != null && activeTrip['orderReference'].toString().isNotEmpty)
                    Text(
                      'Order #${activeTrip['orderReference'].toString().split('-').last.toUpperCase()} · ${activeTrip['restaurantName'] ?? activeTrip['customerName'] ?? ''}',
                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Color(0xFF0F766E)),
                    ),
                  const SizedBox(height: 4),
                  Text('${activeTrip['pickupAddress']} → ${activeTrip['destinationAddress']}', style: const TextStyle(fontWeight: FontWeight.w700)),
                  if ((activeTrip['cashAmount'] ?? activeTrip['estimatedFareLkr']) != null) ...[
                    const SizedBox(height: 4),
                    Text(
                      'Collect: LKR ${activeTrip['cashAmount'] ?? activeTrip['estimatedFareLkr']}'
                      '${(activeTrip['deliveryFee'] as num?) != null && (activeTrip['deliveryFee'] as num) > 0 ? ' (Your Delivery Fee: LKR ${activeTrip['deliveryFee']})' : ''}',
                      style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: Colors.black87),
                    ),
                  ],
                  const SizedBox(height: 10),
                  if (['assigned', 'accepted'].contains(activeTrip['status']))
                    Builder(builder: (_) {
                      final tripId = activeTrip!['id'].toString();
                      final arrBusy = _busyJobIds.contains('status:$tripId');
                      final nextStatus = activeTrip['serviceType'] == 'ride' ? 'arrived' : 'arrived_pickup';
                      return ElevatedButton(
                        onPressed: arrBusy
                            ? null
                            : () async {
                                final messenger = ScaffoldMessenger.of(context);
                                final prevJobs = List<dynamic>.from(_jobs);
                                setState(() {
                                  _busyJobIds.add('status:$tripId');
                                  _jobs = _jobs.map((raw) {
                                    if (raw is Map && raw['id']?.toString() == tripId) {
                                      return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': nextStatus};
                                    }
                                    return raw;
                                  }).toList();
                                });
                                try {
                                  await AryDriverApi.updateStatus(tripId, nextStatus);
                                  unawaited(_refreshJobs());
                                } catch (e) {
                                  if (mounted) {
                                    setState(() => _jobs = prevJobs);
                                    messenger.showSnackBar(
                                      SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                    );
                                  }
                                } finally {
                                  if (mounted) setState(() => _busyJobIds.remove('status:$tripId'));
                                }
                              },
                        child: arrBusy
                            ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                            : const Text('Mark Arrived at Pickup'),
                      );
                    })
                  else if (['arrived', 'arrived_pickup'].contains(activeTrip['status']))
                    Builder(builder: (_) {
                      final st = activeTrip!['serviceType']?.toString() ?? 'ride';
                      final shortRef = activeTrip['orderReference'] != null && activeTrip['orderReference'].toString().isNotEmpty
                          ? 'Order #${activeTrip['orderReference'].toString().split('-').last.toUpperCase()} · '
                          : '';
                      final title = st == 'ride'
                          ? 'Enter Ride Start PIN'
                          : st == 'parcel_delivery'
                              ? 'Enter Sender Pickup PIN'
                              : 'Enter Shop Pickup PIN';
                      final btnText = st == 'ride'
                          ? 'Verify Start PIN'
                          : st == 'parcel_delivery'
                              ? 'Verify Sender Pickup PIN'
                              : 'Verify Shop Pickup PIN';
                      final hint = st == 'ride'
                          ? 'Ask Passenger for the 6-digit Start PIN'
                          : st == 'parcel_delivery'
                              ? 'Ask Sender for the 6-digit Pickup PIN'
                              : '${shortRef}Ask the Shop (${activeTrip['restaurantName'] ?? 'Mart'}) for the 6-digit Pickup PIN';
                      return ElevatedButton(
                        onPressed: () => _promptPinDialog(
                          title: title,
                          isCompletion: false,
                          jobId: activeTrip!['id'].toString(),
                          serviceType: st,
                          pinHint: hint,
                        ),
                        child: Text(btnText),
                      );
                    })
                  else
                    Builder(builder: (_) {
                      final trip = activeTrip!;
                      final tripId = trip['id'].toString();
                      final st = trip['serviceType']?.toString() ?? 'ride';
                      final shortRef = trip['orderReference'] != null && trip['orderReference'].toString().isNotEmpty
                          ? 'Order #${trip['orderReference'].toString().split('-').last.toUpperCase()} · '
                          : '';
                      final cashNum = ((trip['cashAmount'] ?? trip['estimatedFareLkr']) as num?)?.toDouble();
                      final title = st == 'ride'
                          ? 'Verify Passenger Complete PIN'
                          : st == 'parcel_delivery'
                              ? 'Verify Recipient Delivery PIN'
                              : 'Verify Customer Finish PIN';
                      final hint = st == 'ride'
                          ? 'Ask Passenger for the 6-digit Complete PIN'
                          : st == 'parcel_delivery'
                              ? 'Ask Recipient for the 6-digit Delivery PIN'
                              : '${shortRef}Ask Customer for the 6-digit Finish PIN';
                      return ElevatedButton(
                        style: ElevatedButton.styleFrom(backgroundColor: const Color(0xFF15803D), foregroundColor: Colors.white),
                        onPressed: () => _promptPinDialog(
                          title: title,
                          isCompletion: true,
                          jobId: tripId,
                          serviceType: st,
                          expectedCash: cashNum,
                          pinHint: hint,
                        ),
                        child: const Text('Complete Trip & Collect Cash'),
                      );
                    }),
                  if (['assigned', 'accepted', 'arrived', 'arrived_pickup'].contains(activeTrip['status'])) ...[
                    const SizedBox(height: 8),
                    OutlinedButton.icon(
                      style: OutlinedButton.styleFrom(
                        foregroundColor: const Color(0xFFB91C1C),
                        side: const BorderSide(color: Color(0xFFFCA5A5)),
                      ),
                      onPressed: () => _promptCancelTripDialog(activeTrip!['id'].toString()),
                      icon: const Icon(Icons.close, size: 18),
                      label: const Text('Cancel Trip', style: TextStyle(fontWeight: FontWeight.w700)),
                    ),
                  ],
                ],
              ),
            )
          else
            Expanded(
              flex: 3,
              child: ListView.builder(
                padding: const EdgeInsets.all(12),
                itemCount: available.length,
                itemBuilder: (_, i) {
                  final j = available[i];
                  return Card(
                    child: ListTile(
                      title: Text('${j['pickupAddress'] ?? ''} → ${j['destinationAddress'] ?? ''}', maxLines: 2),
                      subtitle: Text('LKR ${j['cashAmount'] ?? j['estimatedFareLkr'] ?? 'Cash'} · ${j['distanceKm'] ?? ''} km'),
                      trailing: Builder(builder: (_) {
                        final jid = j['id'].toString();
                        final cBusy = _busyJobIds.contains(jid);
                        return ElevatedButton(
                          onPressed: cBusy
                              ? null
                              : () async {
                                  final messenger = ScaffoldMessenger.of(context);
                                  final prevJobs = List<dynamic>.from(_jobs);
                                  setState(() {
                                    _busyJobIds.add(jid);
                                    _jobs = _jobs.map((raw) {
                                      if (raw is Map && raw['id']?.toString() == jid) {
                                        return <String, dynamic>{...Map<String, dynamic>.from(raw), 'status': 'accepted', 'driverId': AryDriverApi.currentUser?['id'] ?? 'me'};
                                      }
                                      return raw;
                                    }).toList();
                                  });
                                  try {
                                    await AryDriverApi.claimJob(jid);
                                    unawaited(_refreshJobs());
                                  } catch (e) {
                                    if (mounted) {
                                      setState(() => _jobs = prevJobs);
                                      messenger.showSnackBar(
                                        SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
                                      );
                                      unawaited(_refreshJobs());
                                    }
                                  } finally {
                                    if (mounted) setState(() => _busyJobIds.remove(jid));
                                  }
                                },
                          child: cBusy
                              ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                              : const Text('Claim'),
                        );
                      }),
                    ),
                  );
                },
              ),
            ),
        ],
      ),
      ),
    );
  }
}

const List<String> kSriLanka25Districts = [
  'Ampara', 'Anuradhapura', 'Badulla', 'Batticaloa', 'Colombo',
  'Galle', 'Gampaha', 'Hambantota', 'Jaffna', 'Kalutara',
  'Kandy', 'Kegalle', 'Kilinochchi', 'Kurunegala', 'Mannar',
  'Matale', 'Matara', 'Monaragala', 'Mullaitivu', 'Nuwara Eliya',
  'Polonnaruwa', 'Puttalam', 'Ratnapura', 'Trincomalee', 'Vavuniya',
];

class _DistrictCityField extends StatefulWidget {
  final TextEditingController controller;
  final String labelText;
  const _DistrictCityField({required this.controller, required this.labelText});

  @override
  State<_DistrictCityField> createState() => _DistrictCityFieldState();
}

class _DistrictCityFieldState extends State<_DistrictCityField> {
  final FocusNode _focus = FocusNode();
  bool _open = false;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() {
      if (mounted) setState(() => _open = _focus.hasFocus);
    });
  }

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final q = widget.controller.text.trim().toLowerCase();
    final matches = q.isEmpty
        ? kSriLanka25Districts
        : kSriLanka25Districts.where((d) => d.toLowerCase().contains(q)).toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        TextField(
          controller: widget.controller,
          focusNode: _focus,
          onChanged: (_) => setState(() => _open = true),
          decoration: InputDecoration(
            labelText: widget.labelText,
            border: const OutlineInputBorder(),
            suffixIcon: IconButton(
              icon: Icon(_open ? Icons.keyboard_arrow_up : Icons.keyboard_arrow_down),
              onPressed: () {
                if (_open) {
                  _focus.unfocus();
                  setState(() => _open = false);
                } else {
                  _focus.requestFocus();
                  setState(() => _open = true);
                }
              },
            ),
          ),
        ),
        if (_open && matches.isNotEmpty)
          Container(
            margin: const EdgeInsets.only(top: 4),
            constraints: const BoxConstraints(maxHeight: 168),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: const Color(0xFFCBD5E1)),
              boxShadow: const [BoxShadow(color: Colors.black12, blurRadius: 6)],
            ),
            child: ListView.separated(
              shrinkWrap: true,
              padding: EdgeInsets.zero,
              itemCount: matches.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (_, i) {
                final district = matches[i];
                return ListTile(
                  dense: true,
                  leading: const Icon(Icons.location_city, size: 18, color: Color(0xFF15803D)),
                  title: Text(district, style: const TextStyle(fontWeight: FontWeight.w600)),
                  onTap: () {
                    widget.controller.text = district;
                    widget.controller.selection = TextSelection.collapsed(offset: district.length);
                    _focus.unfocus();
                    setState(() => _open = false);
                  },
                );
              },
            ),
          ),
      ],
    );
  }
}
