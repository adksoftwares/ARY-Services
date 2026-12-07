import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';
import '../services/ary_api.dart';

class SriLankaPlace {
  final String name;
  final String subtitle;
  final double lat;
  final double lng;
  const SriLankaPlace(this.name, this.subtitle, this.lat, this.lng);
}

const List<SriLankaPlace> kSriLankaQuickPlaces = [
  SriLankaPlace('Colombo 03 (Kollupitiya)', 'Colombo, Western Province', 6.9147, 79.8528),
  SriLankaPlace('Kandy City Center', 'Kandy, Central Province', 7.2906, 80.6337),
  SriLankaPlace('Peradeniya Royal Gardens', 'Kandy District', 7.2699, 80.5955),
  SriLankaPlace('Galle Fort & Town', 'Galle, Southern Province', 6.0329, 80.2168),
  SriLankaPlace('Batticaloa Town', 'Batticaloa, Eastern Province', 7.7170, 81.7000),
];

const List<Map<String, dynamic>> kVehicleTiers = [
  {'id': 'tuk', 'label': 'Tuk', 'emoji': '🛺', 'minLkr': 180, 'baseFare': 100, 'perKm': 95, 'eta': 3},
  {'id': 'bike', 'label': 'Bike', 'emoji': '🛵', 'minLkr': 140, 'baseFare': 110, 'perKm': 60, 'eta': 2},
  {'id': 'mini', 'label': 'Mini', 'emoji': '🚗', 'minLkr': 300, 'baseFare': 220, 'perKm': 135, 'eta': 4},
  {'id': 'car', 'label': 'Car', 'emoji': '🚘', 'minLkr': 400, 'baseFare': 300, 'perKm': 175, 'eta': 5},
  {'id': 'van', 'label': 'Van', 'emoji': '🚐', 'minLkr': 600, 'baseFare': 450, 'perKm': 240, 'eta': 7},
];

class RideScreen extends StatefulWidget {
  final VoidCallback onRequireLogin;
  final String? initialDestinationLabel;
  final LatLng? initialDestinationCoords;
  final String initialServiceType;
  final bool isActive;

  const RideScreen({
    super.key,
    required this.onRequireLogin,
    this.initialDestinationLabel,
    this.initialDestinationCoords,
    this.initialServiceType = 'ride',
    this.isActive = false,
  });

  @override
  State<RideScreen> createState() => RideScreenState();
}

class RideScreenState extends State<RideScreen> with WidgetsBindingObserver {
  final MapController _mapController = MapController();
  final DraggableScrollableController _sheetController = DraggableScrollableController();
  final TextEditingController _pickupController = TextEditingController(text: 'Current GPS Location');
  final TextEditingController _destController = TextEditingController();
  final TextEditingController _promoController = TextEditingController();
  final TextEditingController _recipientPhoneCtrl = TextEditingController();
  final TextEditingController _weightCtrl = TextEditingController(text: '1');
  final TextEditingController _codCtrl = TextEditingController(text: '0');
  final FocusNode _pickupFocus = FocusNode();
  final FocusNode _destFocus = FocusNode();

  LatLng _pickupCoords = const LatLng(7.2906, 80.6337);
  String _pickupLabel = 'Current GPS Location';
  LatLng? _dropoffCoords;
  late String _serviceMode; // 'ride' | 'parcel_delivery'
  String _selectedVehicle = 'tuk';
  String _appliedPromo = '';
  bool _busy = false;
  bool _estimating = false;

  // 2-step search state + live map autocomplete
  bool _isSearchingPlace = true;
  String _editingField = 'dropoff'; // 'pickup' | 'dropoff'
  bool _searchingGeo = false;
  List<SriLankaPlace> _searchResults = [];
  Timer? _searchDebounce;
  int _searchSeq = 0;

  List<LatLng> _routePoints = [];
  List<dynamic> _vehicleQuotes = [];
  List<dynamic> _nearbyDrivers = [];
  Map<String, dynamic>? _estimate;
  Map<String, dynamic>? _activeJob;
  Map<String, dynamic>? _liveDriverLoc;
  int? _liveDriverEta;
  Timer? _pollTimer;
  bool _foreground = true;
  bool _refreshingJobs = false;
  bool _loadingNearby = false;
  int _pollTick = 0;

  /// Called by CustomerShell PopScope when Android Back is pressed inside Rides tab.
  /// Returns true if an inner step was popped, false if already at Ride root.
  bool handleBack() {
    if (_activeJob != null) return false;
    if (!_isSearchingPlace && _dropoffCoords != null) {
      setState(() {
        _isSearchingPlace = true;
        _editingField = 'dropoff';
      });
      _animateSheet(0.76);
      return true;
    }
    if (_dropoffCoords != null && _isSearchingPlace) {
      // Clear active dropoff back to clean search list first, or exit search?
      // Returning to clean destination picker clears current route if user hit Back from search after picking once.
      FocusManager.instance.primaryFocus?.unfocus();
      setState(() {
        _dropoffCoords = null;
        _routePoints = [];
        _estimate = null;
        _vehicleQuotes = [];
        _destController.clear();
        _searchResults = [];
        _isSearchingPlace = true;
        _editingField = 'dropoff';
      });
      _animateSheet(0.55);
      return true;
    }
    return false;
  }

  void _animateSheet(double size) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_sheetController.isAttached) {
        _sheetController.animateTo(
          size,
          duration: const Duration(milliseconds: 220),
          curve: Curves.easeOutCubic,
        );
      }
    });
  }

  @override
  void initState() {
    super.initState();
    _serviceMode = widget.initialServiceType == 'parcel_delivery' ? 'parcel_delivery' : 'ride';
    if (_serviceMode == 'parcel_delivery') {
      _selectedVehicle = 'bike';
    }
    if (widget.initialDestinationLabel != null) {
      _destController.text = widget.initialDestinationLabel!;
    }
    if (widget.initialDestinationCoords != null) {
      _dropoffCoords = widget.initialDestinationCoords;
      _isSearchingPlace = false;
      _applyInstantLocalEstimate();
    }
    for (final j in AryCustomerApi.cachedMyJobs) {
      if (j is Map<String, dynamic> &&
          const {'ride', 'parcel_delivery'}.contains(j['serviceType']) &&
          const {'requested', 'assigned', 'accepted', 'arrived', 'arrived_pickup', 'picked_up', 'in_progress', 'in_transit'}.contains(j['status'])) {
        _activeJob = j;
        break;
      }
    }
    WidgetsBinding.instance.addObserver(this);
    _initGps();
    _loadNearbyDrivers();
    _setupRealtime();
    _refreshMyJobs();
    if (_dropoffCoords != null) {
      _loadFareEstimate();
    }
    _pollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (!mounted || !_foreground || !widget.isActive) return;
      _pollTick++;
      _refreshMyJobs();
      if (_pollTick % 3 == 0 || _activeJob != null) {
        _loadNearbyDrivers();
      }
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (_foreground && widget.isActive) {
      _refreshMyJobs();
      _loadNearbyDrivers();
    }
  }

  @override
  void didUpdateWidget(covariant RideScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive) {
      _refreshMyJobs();
      _loadNearbyDrivers();
    }
    if (widget.initialServiceType != oldWidget.initialServiceType) {
      setState(() {
        _serviceMode = widget.initialServiceType == 'parcel_delivery' ? 'parcel_delivery' : 'ride';
        if (_serviceMode == 'parcel_delivery' && _selectedVehicle == 'tuk') {
          _selectedVehicle = 'bike';
        }
      });
      if (_dropoffCoords != null) {
        _applyInstantLocalEstimate();
        unawaited(_loadFareEstimate());
      }
    }
    if (widget.initialDestinationCoords != oldWidget.initialDestinationCoords ||
        widget.initialDestinationLabel != oldWidget.initialDestinationLabel) {
      if (widget.initialDestinationCoords != null) {
        setState(() {
          _destController.text = widget.initialDestinationLabel ?? '';
          _dropoffCoords = widget.initialDestinationCoords;
          _isSearchingPlace = false;
        });
        _animateSheet(0.50);
        _loadFareEstimate();
      } else {
        setState(() {
          _dropoffCoords = null;
          _routePoints = [];
          _estimate = null;
          _vehicleQuotes = [];
          _destController.clear();
          _isSearchingPlace = true;
          _editingField = 'dropoff';
        });
        _animateSheet(0.55);
      }
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pollTimer?.cancel();
    _searchDebounce?.cancel();
    _sheetController.dispose();
    _pickupController.dispose();
    _destController.dispose();
    _promoController.dispose();
    _recipientPhoneCtrl.dispose();
    _weightCtrl.dispose();
    _codCtrl.dispose();
    _pickupFocus.dispose();
    _destFocus.dispose();
    AryCustomerApi.disconnectSocket();
    super.dispose();
  }

  Future<void> _initGps() async {
    try {
      var perm = await Geolocator.checkPermission();
      if (perm == LocationPermission.denied) {
        perm = await Geolocator.requestPermission();
      }
      if (perm == LocationPermission.deniedForever || perm == LocationPermission.denied) return;
      final pos = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 8)),
      );
      if (!mounted) return;
      final coords = LatLng(pos.latitude, pos.longitude);
      setState(() {
        _pickupCoords = coords;
        _pickupLabel = 'Current GPS (${pos.latitude.toStringAsFixed(4)}, ${pos.longitude.toStringAsFixed(4)})';
        _pickupController.text = _pickupLabel;
      });
      _mapController.move(coords, 15.0);
      _loadNearbyDrivers();
      if (_dropoffCoords != null) _loadFareEstimate();

      // Resolve friendly Sri Lanka place name in background
      final placeName = await AryCustomerApi.reverseGeocode(pos.latitude, pos.longitude);
      if (mounted && placeName != null && placeName.isNotEmpty) {
        setState(() {
          _pickupLabel = placeName;
          if (!_pickupFocus.hasFocus) {
            _pickupController.text = placeName;
          }
        });
      }
    } catch (_) {}
  }

  void _setupRealtime() {
    if (AryCustomerApi.token == null || AryCustomerApi.token!.isEmpty) return;
    AryCustomerApi.connectSocket(
      onDriverLocation: (payload) {
        if (!mounted || payload is! Map) return;
        final loc = payload['driverLocation'];
        if (loc is Map) {
          setState(() {
            _liveDriverLoc = Map<String, dynamic>.from(loc);
            if (payload['driverEtaMinutes'] is num) {
              _liveDriverEta = (payload['driverEtaMinutes'] as num).toInt();
            }
          });
        }
      },
      onRideMatched: (_) => _refreshMyJobs(),
      onStatusUpdated: (_) => _refreshMyJobs(),
    );
  }

  Future<void> _loadNearbyDrivers() async {
    if (_loadingNearby) return;
    _loadingNearby = true;
    try {
      final drivers = await AryCustomerApi.fetchNearbyDrivers(_pickupCoords.latitude, _pickupCoords.longitude);
      if (mounted) setState(() => _nearbyDrivers = drivers);
    } finally {
      _loadingNearby = false;
    }
  }

  Future<void> _refreshMyJobs() async {
    if (_refreshingJobs) return;
    _refreshingJobs = true;
    try {
      final jobs = await AryCustomerApi.fetchMyJobs();
      if (!mounted) return;
      const activeStatuses = {'requested', 'assigned', 'accepted', 'arrived', 'arrived_pickup', 'picked_up', 'in_progress', 'in_transit'};
      Map<String, dynamic>? foundActive;
      for (final j in jobs) {
        if (j is Map<String, dynamic> &&
            const {'ride', 'parcel_delivery'}.contains(j['serviceType']) &&
            activeStatuses.contains(j['status'])) {
          foundActive = j;
          break;
        }
      }
      setState(() {
        _activeJob = foundActive;
        if (foundActive != null && foundActive['driverLocation'] is Map && _liveDriverLoc == null) {
          _liveDriverLoc = Map<String, dynamic>.from(foundActive['driverLocation'] as Map);
        }
      });
      if (foundActive != null && foundActive['id'] != null) {
        AryCustomerApi.subscribeToRide(foundActive['id'].toString());
      }
    } finally {
      _refreshingJobs = false;
    }
  }

  void _onSearchQueryChanged(String field, String value) {
    _searchDebounce?.cancel();
    setState(() {
      _editingField = field;
      _isSearchingPlace = true;
    });

    final trimmed = value.trim();
    if (trimmed.length < 2) {
      setState(() {
        _searchResults = [];
        _searchingGeo = false;
      });
      return;
    }

    setState(() => _searchingGeo = true);
    final reqSeq = ++_searchSeq;
    _searchDebounce = Timer(const Duration(milliseconds: 280), () async {
      final raw = await AryCustomerApi.searchLocations(
        trimmed,
        lat: _pickupCoords.latitude,
        lng: _pickupCoords.longitude,
      );
      if (!mounted || reqSeq != _searchSeq) return;
      final mapped = raw
          .map((m) => SriLankaPlace(
                m['name'].toString(),
                m['displayName'].toString(),
                (m['lat'] as num).toDouble(),
                (m['lng'] as num).toDouble(),
              ))
          .toList();
      setState(() {
        _searchResults = mapped;
        _searchingGeo = false;
      });
    });
  }

  Future<void> _selectPlace(SriLankaPlace place) async {
    FocusManager.instance.primaryFocus?.unfocus();
    if (_editingField == 'pickup') {
      setState(() {
        _pickupLabel = place.name;
        _pickupController.text = place.name;
        _pickupCoords = LatLng(place.lat, place.lng);
        _searchResults = [];
        _isSearchingPlace = _dropoffCoords == null;
        _editingField = 'dropoff';
      });
      _mapController.move(_pickupCoords, 15.0);
      _loadNearbyDrivers();
      if (_dropoffCoords != null) {
        _applyInstantLocalEstimate();
        _animateSheet(0.50);
        unawaited(_loadFareEstimate());
      }
      return;
    }

    setState(() {
      _destController.text = place.name;
      _dropoffCoords = LatLng(place.lat, place.lng);
      _searchResults = [];
      _isSearchingPlace = false;
    });
    _applyInstantLocalEstimate();
    _animateSheet(0.50);
    unawaited(_loadFareEstimate());
  }

  void _applyInstantLocalEstimate() {
    if (_dropoffCoords == null) return;
    final meters = const Distance().as(LengthUnit.Meter, _pickupCoords, _dropoffCoords!);
    final km = math.max(0.8, (meters / 1000.0) * 1.22);
    final isParcel = _serviceMode == 'parcel_delivery';
    const parcelRates = {
      'bike': {'min': 180.0, 'base': 140.0, 'perKm': 60.0},
      'tuk': {'min': 240.0, 'base': 160.0, 'perKm': 90.0},
      'mini': {'min': 340.0, 'base': 250.0, 'perKm': 130.0},
      'car': {'min': 430.0, 'base': 330.0, 'perKm': 165.0},
      'van': {'min': 650.0, 'base': 500.0, 'perKm': 230.0},
    };
    final quotes = kVehicleTiers.map((t) {
      final tid = t['id'] as String;
      final rates = isParcel ? parcelRates[tid]! : null;
      final minLkr = rates != null ? rates['min']! : (t['minLkr'] as num).toDouble();
      final baseFare = rates != null ? rates['base']! : (t['baseFare'] as num).toDouble();
      final perKm = rates != null ? rates['perKm']! : (t['perKm'] as num).toDouble();
      final raw = math.max(minLkr, baseFare + km * perKm);
      final rounded = ((raw / 10.0).ceil() * 10);
      return <String, dynamic>{
        'id': tid,
        'vehicleType': tid,
        'label': t['label'],
        'fareLkr': rounded,
        'perKmRate': perKm.round(),
        'total': rounded,
        'etaMinutes': math.max(2, (km * 2.2).round()),
      };
    }).toList();
    final selectedQuote = quotes.firstWhere(
      (q) => q['id'] == _selectedVehicle,
      orElse: () => quotes.first,
    );
    setState(() {
      _routePoints = [_pickupCoords, _dropoffCoords!];
      _vehicleQuotes = quotes;
      _estimate = {
        'distanceKm': km.toStringAsFixed(1),
        'etaMinutes': selectedQuote['etaMinutes'],
        'total': selectedQuote['total'],
      };
    });
    _fitRouteBounds();
  }

  Future<void> _loadFareEstimate() async {
    if (_dropoffCoords == null) return;
    setState(() => _estimating = true);
    try {
      final data = await AryCustomerApi.fetchFareEstimate(
        pickupLat: _pickupCoords.latitude,
        pickupLng: _pickupCoords.longitude,
        destinationLat: _dropoffCoords!.latitude,
        destinationLng: _dropoffCoords!.longitude,
        serviceType: _serviceMode,
        vehicleType: _selectedVehicle,
        promoCode: _serviceMode == 'ride' ? _appliedPromo : '',
      );
      if (!mounted) return;
      final rawGeom = (data['routeGeometry'] as List<dynamic>?) ?? [];
      final parsedPts = <LatLng>[];
      for (final p in rawGeom) {
        if (p is List && p.length >= 2) {
          parsedPts.add(LatLng((p[0] as num).toDouble(), (p[1] as num).toDouble()));
        }
      }
      setState(() {
        _estimate = data['estimate'] is Map
            ? Map<String, dynamic>.from(data['estimate'] as Map)
            : null;
        _vehicleQuotes = (data['vehicleOptions'] as List<dynamic>?) ?? [];
        _routePoints = parsedPts.isNotEmpty ? parsedPts : [_pickupCoords, _dropoffCoords!];
      });
      _fitRouteBounds();
    } catch (_) {
    } finally {
      if (mounted) setState(() => _estimating = false);
    }
  }

  void _fitRouteBounds() {
    if (_dropoffCoords == null) return;
    final bounds = LatLngBounds.fromPoints([_pickupCoords, _dropoffCoords!, ..._routePoints]);
    _mapController.fitCamera(CameraFit.bounds(bounds: bounds, padding: const EdgeInsets.fromLTRB(48, 80, 48, 340)));
  }

  Future<void> _bookRide() async {
    if (AryCustomerApi.token == null || AryCustomerApi.token!.isEmpty) {
      widget.onRequireLogin();
      return;
    }
    if (_dropoffCoords == null) return;
    final isParcel = _serviceMode == 'parcel_delivery';
    if (isParcel) {
      final recipPhone = _recipientPhoneCtrl.text.trim();
      final wt = double.tryParse(_weightCtrl.text.trim()) ?? 0;
      if (recipPhone.length < 9 || wt <= 0 || wt > 100) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Enter recipient phone number (+94...) and parcel weight (0.1 - 100 kg).')),
        );
        return;
      }
    }
    setState(() => _busy = true);
    try {
      final codItem = int.tryParse(_codCtrl.text.trim()) ?? 0;
      final res = isParcel
          ? await AryCustomerApi.bookParcel(
              pickupAddress: _pickupLabel,
              destinationAddress: _destController.text.trim(),
              pickupLat: _pickupCoords.latitude,
              pickupLng: _pickupCoords.longitude,
              destinationLat: _dropoffCoords!.latitude,
              destinationLng: _dropoffCoords!.longitude,
              pickupContact: (AryCustomerApi.currentUser?['phone'] ?? '0770000000').toString(),
              recipientContact: _recipientPhoneCtrl.text.trim(),
              weightKg: double.tryParse(_weightCtrl.text.trim()) ?? 1,
              vehicleType: _selectedVehicle,
              itemAmount: codItem > 0 ? codItem : 0,
            )
          : await AryCustomerApi.bookRide(
              pickupAddress: _pickupLabel,
              destinationAddress: _destController.text.trim(),
              pickupLat: _pickupCoords.latitude,
              pickupLng: _pickupCoords.longitude,
              destinationLat: _dropoffCoords!.latitude,
              destinationLng: _dropoffCoords!.longitude,
              vehicleType: _selectedVehicle,
              promoCode: _appliedPromo,
            );
      _setupRealtime();
      if (mounted && res['job'] is Map) {
        final createdJob = Map<String, dynamic>.from(res['job'] as Map);
        setState(() => _activeJob = createdJob);
        AryCustomerApi.subscribeToRide(createdJob['id'].toString());
        unawaited(_refreshMyJobs());
      } else {
        await _refreshMyJobs();
      }
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            isParcel
                ? 'Courier requested! Give Pickup PIN to Rider at pickup & Complete PIN to Recipient.'
                : 'Ride requested! Sequential 15s driver dispatch active.',
          ),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final driverLatLng = _liveDriverLoc != null && _liveDriverLoc!['lat'] is num && _liveDriverLoc!['lng'] is num
        ? LatLng((_liveDriverLoc!['lat'] as num).toDouble(), (_liveDriverLoc!['lng'] as num).toDouble())
        : null;
    final driverHeadingDeg = (_liveDriverLoc?['heading'] as num?)?.toDouble() ?? 0.0;
    final showSearchStep = _dropoffCoords == null || _isSearchingPlace;

    return Stack(
      children: [
        FlutterMap(
          mapController: _mapController,
          options: MapOptions(
            initialCenter: _pickupCoords,
            initialZoom: 14.2,
            onTap: (_, point) async {
              FocusManager.instance.primaryFocus?.unfocus();
              final fallbackLabel = 'Pinned (${point.latitude.toStringAsFixed(4)}, ${point.longitude.toStringAsFixed(4)})';
              setState(() {
                _dropoffCoords = point;
                _destController.text = fallbackLabel;
                _isSearchingPlace = false;
              });
              _animateSheet(0.50);
              _loadFareEstimate();
              final addr = await AryCustomerApi.reverseGeocode(point.latitude, point.longitude);
              if (mounted && addr != null && addr.isNotEmpty) {
                setState(() => _destController.text = addr);
              }
            },
          ),
          children: [
            TileLayer(
              urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
              userAgentPackageName: 'com.aryservices.customer',
            ),
            if (_routePoints.length >= 2)
              PolylineLayer(
                polylines: [
                  Polyline(
                    points: _routePoints,
                    color: const Color(0xFF15803D),
                    strokeWidth: 5.0,
                    borderColor: Colors.white,
                    borderStrokeWidth: 2.0,
                  ),
                ],
              ),
            if (driverLatLng != null)
              PolylineLayer(
                polylines: [
                  Polyline(
                    points: [driverLatLng, _pickupCoords],
                    color: const Color(0xFF2563EB),
                    strokeWidth: 4.0,
                  ),
                ],
              ),
            MarkerLayer(
              markers: [
                Marker(
                  point: _pickupCoords,
                  width: 36,
                  height: 36,
                  child: Container(
                    decoration: BoxDecoration(
                      color: const Color(0xFF15803D),
                      shape: BoxShape.circle,
                      border: Border.all(color: Colors.white, width: 3),
                      boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 8)],
                    ),
                    alignment: Alignment.center,
                    child: const Text('P', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900)),
                  ),
                ),
                if (_dropoffCoords != null)
                  Marker(
                    point: _dropoffCoords!,
                    width: 36,
                    height: 36,
                    child: Container(
                      decoration: BoxDecoration(
                        color: const Color(0xFFEA580C),
                        borderRadius: BorderRadius.circular(10),
                        border: Border.all(color: Colors.white, width: 3),
                        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 8)],
                      ),
                      alignment: Alignment.center,
                      child: const Text('D', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900)),
                    ),
                  ),
                if (driverLatLng != null)
                  Marker(
                    point: driverLatLng,
                    width: 44,
                    height: 44,
                    child: Transform.rotate(
                      angle: driverHeadingDeg * math.pi / 180,
                      child: Container(
                        decoration: BoxDecoration(
                          color: const Color(0xFF0F172A),
                          shape: BoxShape.circle,
                          border: Border.all(color: const Color(0xFF22C55E), width: 3),
                        ),
                        child: const Icon(Icons.navigation, color: Color(0xFF22C55E), size: 22),
                      ),
                    ),
                  )
                else
                  ..._nearbyDrivers.whereType<Map>().map((drv) {
                    final lat = (drv['lat'] as num?)?.toDouble();
                    final lng = (drv['lng'] as num?)?.toDouble();
                    if (lat == null || lng == null) return null;
                    return Marker(
                      point: LatLng(lat, lng),
                      width: 28,
                      height: 28,
                      child: Container(
                        decoration: BoxDecoration(
                          color: Colors.white,
                          shape: BoxShape.circle,
                          border: Border.all(color: const Color(0xFF15803D), width: 1.5),
                        ),
                        alignment: Alignment.center,
                        child: const Text('🛺', style: TextStyle(fontSize: 14)),
                      ),
                    );
                  }).whereType<Marker>(),
              ],
            ),
          ],
        ),

        Positioned(
          top: MediaQuery.of(context).padding.top + 12,
          right: 14,
          child: FloatingActionButton.small(
            heroTag: 'gps_btn',
            backgroundColor: Colors.white,
            foregroundColor: const Color(0xFF0F172A),
            onPressed: _initGps,
            child: const Icon(Icons.my_location),
          ),
        ),

        DraggableScrollableSheet(
          controller: _sheetController,
          initialChildSize: _dropoffCoords == null ? 0.54 : 0.50,
          minChildSize: 0.24,
          maxChildSize: 0.88,
          builder: (context, scrollController) {
            final suggestions = _searchResults.isNotEmpty || (_editingField == 'dropoff' ? _destController.text.trim().length >= 2 : _pickupController.text.trim().length >= 2)
                ? _searchResults
                : kSriLankaQuickPlaces;

            return Container(
              decoration: const BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
                boxShadow: [BoxShadow(color: Colors.black26, blurRadius: 18, offset: Offset(0, -4))],
              ),
              child: ListView(
                controller: scrollController,
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 24),
                children: [
                  Center(
                    child: Container(
                      width: 44,
                      height: 5,
                      margin: const EdgeInsets.only(bottom: 10),
                      decoration: BoxDecoration(color: Colors.grey.shade300, borderRadius: BorderRadius.circular(99)),
                    ),
                  ),
                  if (_activeJob != null) _buildActiveTripCard(_activeJob!) else ...[
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Row(
                          children: [
                            if (!showSearchStep || _dropoffCoords != null)
                              IconButton(
                                icon: const Icon(Icons.arrow_back),
                                tooltip: 'Previous step',
                                padding: EdgeInsets.zero,
                                constraints: const BoxConstraints(),
                                onPressed: () => handleBack(),
                              ),
                            if (!showSearchStep || _dropoffCoords != null) const SizedBox(width: 8),
                            Text(
                              showSearchStep
                                  ? (_editingField == 'pickup'
                                      ? 'Pickup Location'
                                      : (_serviceMode == 'parcel_delivery' ? 'Courier Drop-off?' : 'Where to?'))
                                  : (_serviceMode == 'parcel_delivery' ? 'Confirm Courier Parcel' : 'Confirm Your Ride'),
                              style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800),
                            ),
                          ],
                        ),
                        if (!showSearchStep && _estimate != null)
                          Chip(
                            label: Text('${_estimate!['distanceKm']} km · ~${_estimate!['etaMinutes']}m'),
                            backgroundColor: const Color(0xFFDCFCE7),
                            labelStyle: const TextStyle(color: Color(0xFF15803D), fontWeight: FontWeight.w700),
                          )
                        else if (_estimating)
                          const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                      ],
                    ),
                    const SizedBox(height: 8),
                    SegmentedButton<String>(
                      segments: const [
                        ButtonSegment(value: 'ride', label: Text('🚕 Passenger Ride')),
                        ButtonSegment(value: 'parcel_delivery', label: Text('📦 Courier / Parcel')),
                      ],
                      selected: {_serviceMode},
                      onSelectionChanged: (sel) {
                        final next = sel.first;
                        setState(() {
                          _serviceMode = next;
                          if (next == 'parcel_delivery') _selectedVehicle = 'bike';
                        });
                        if (_dropoffCoords != null) {
                          _applyInstantLocalEstimate();
                          unawaited(_loadFareEstimate());
                        }
                      },
                    ),
                    const SizedBox(height: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      decoration: BoxDecoration(
                        color: const Color(0xFFF8FAFC),
                        borderRadius: BorderRadius.circular(14),
                        border: Border.all(color: const Color(0xFFE2E8F0)),
                      ),
                      child: Column(
                        children: [
                          Row(
                            children: [
                              const Icon(Icons.circle, size: 10, color: Color(0xFF15803D)),
                              const SizedBox(width: 8),
                              Expanded(
                                child: TextField(
                                  controller: _pickupController,
                                  focusNode: _pickupFocus,
                                  style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                                  decoration: const InputDecoration.collapsed(hintText: 'Search pickup location'),
                                  onTap: () {
                                    setState(() {
                                      _editingField = 'pickup';
                                      _isSearchingPlace = true;
                                    });
                                    _animateSheet(0.78);
                                  },
                                  onChanged: (v) => _onSearchQueryChanged('pickup', v),
                                ),
                              ),
                              IconButton(
                                icon: const Icon(Icons.my_location, size: 18, color: Color(0xFF15803D)),
                                padding: EdgeInsets.zero,
                                constraints: const BoxConstraints(),
                                tooltip: 'Use current GPS',
                                onPressed: _initGps,
                              ),
                            ],
                          ),
                          const Divider(height: 16),
                          Row(
                            children: [
                              const Icon(Icons.square, size: 10, color: Color(0xFFEA580C)),
                              const SizedBox(width: 8),
                              Expanded(
                                child: TextField(
                                  controller: _destController,
                                  focusNode: _destFocus,
                                  style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
                                  decoration: const InputDecoration.collapsed(hintText: 'Search any street, school, kovil or town...'),
                                  onTap: () {
                                    setState(() {
                                      _editingField = 'dropoff';
                                      _isSearchingPlace = true;
                                    });
                                    _animateSheet(0.78);
                                  },
                                  onChanged: (v) => _onSearchQueryChanged('dropoff', v),
                                ),
                              ),
                              if (_destController.text.isNotEmpty)
                                IconButton(
                                  icon: const Icon(Icons.close, size: 18, color: Colors.black45),
                                  padding: EdgeInsets.zero,
                                  constraints: const BoxConstraints(),
                                  onPressed: () {
                                    setState(() {
                                      _destController.clear();
                                      _searchResults = [];
                                      _isSearchingPlace = true;
                                      _editingField = 'dropoff';
                                    });
                                    _destFocus.requestFocus();
                                  },
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    if (_searchingGeo) ...[
                      const SizedBox(height: 8),
                      const LinearProgressIndicator(minHeight: 2),
                    ],
                    const SizedBox(height: 10),
                    if (showSearchStep) ...[
                      if (_editingField == 'pickup')
                        ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: const CircleAvatar(
                            backgroundColor: Color(0xFFDCFCE7),
                            child: Icon(Icons.my_location, color: Color(0xFF15803D), size: 18),
                          ),
                          title: const Text('Use My Current GPS Location', style: TextStyle(fontWeight: FontWeight.w700)),
                          onTap: () async {
                            await _initGps();
                            setState(() {
                              _isSearchingPlace = _dropoffCoords == null;
                              _editingField = 'dropoff';
                            });
                          },
                        ),
                      if (suggestions.isEmpty && !_searchingGeo)
                        const Padding(
                          padding: EdgeInsets.symmetric(vertical: 18),
                          child: Text(
                            'No places matched that spelling. Try nearby road, town or tap directly on the map.',
                            style: TextStyle(color: Colors.black54, fontSize: 13),
                          ),
                        )
                      else
                        ...suggestions.map(
                          (place) => ListTile(
                            dense: true,
                            contentPadding: EdgeInsets.zero,
                            leading: const CircleAvatar(
                              backgroundColor: Color(0xFFF1F5F9),
                              child: Icon(Icons.location_on, color: Color(0xFF15803D), size: 18),
                            ),
                            title: Text(place.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                            subtitle: Text(place.subtitle, maxLines: 2, overflow: TextOverflow.ellipsis),
                            trailing: const Icon(Icons.north_west, size: 15, color: Colors.black45),
                            onTap: () => _selectPlace(place),
                          ),
                        ),
                    ] else ...[
                      SizedBox(
                        height: 138,
                        child: ListView.separated(
                          scrollDirection: Axis.horizontal,
                          itemCount: kVehicleTiers.length,
                          separatorBuilder: (_, _) => const SizedBox(width: 10),
                          itemBuilder: (_, idx) {
                            final tier = kVehicleTiers[idx];
                            final id = tier['id'] as String;
                            final selected = _selectedVehicle == id;
                            Map<String, dynamic>? liveQuote;
                            for (final q in _vehicleQuotes) {
                              if (q is Map && q['id'] == id) {
                                liveQuote = Map<String, dynamic>.from(q);
                                break;
                              }
                            }
                            final fareVal = liveQuote?['fareLkr'] ?? tier['minLkr'];
                            final perKmVal = liveQuote?['perKmRate'] ?? tier['perKm'];
                            return GestureDetector(
                              onTap: () => setState(() {
                                _selectedVehicle = id;
                                if (liveQuote != null && _estimate != null) {
                                  _estimate = {
                                    ..._estimate!,
                                    'total': liveQuote['fareLkr'] ?? liveQuote['total'],
                                    'etaMinutes': liveQuote['etaMinutes'] ?? _estimate!['etaMinutes'],
                                  };
                                }
                              }),
                              child: Container(
                                width: 118,
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                decoration: BoxDecoration(
                                  color: selected ? const Color(0xFFECFDF5) : Colors.white,
                                  borderRadius: BorderRadius.circular(16),
                                  border: Border.all(
                                    color: selected ? const Color(0xFF15803D) : const Color(0xFFE2E8F0),
                                    width: selected ? 2 : 1,
                                  ),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                  children: [
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        Text(tier['emoji'] as String, style: const TextStyle(fontSize: 22)),
                                        Text('~${liveQuote?['etaMinutes'] ?? tier['eta']}m', style: const TextStyle(fontSize: 11, color: Color(0xFF15803D), fontWeight: FontWeight.w700)),
                                      ],
                                    ),
                                    Text(tier['label'] as String, style: const TextStyle(fontWeight: FontWeight.w800)),
                                    Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Text('LKR $fareVal', style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 14)),
                                        Text('LKR $perKmVal/km', style: const TextStyle(fontSize: 10, color: Colors.black54, fontWeight: FontWeight.w600)),
                                      ],
                                    ),
                                  ],
                                ),
                              ),
                            );
                          },
                        ),
                      ),
                      const SizedBox(height: 10),
                      if (_serviceMode == 'parcel_delivery') ...[
                        Row(
                          children: [
                            Expanded(
                              flex: 2,
                              child: TextField(
                                controller: _recipientPhoneCtrl,
                                keyboardType: TextInputType.phone,
                                decoration: InputDecoration(
                                  isDense: true,
                                  labelText: 'Recipient Phone',
                                  hintText: '077XXXXXXX',
                                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: TextField(
                                controller: _weightCtrl,
                                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                                decoration: InputDecoration(
                                  isDense: true,
                                  labelText: 'Weight (kg)',
                                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _codCtrl,
                          keyboardType: TextInputType.number,
                          onChanged: (_) => setState(() {}),
                          decoration: InputDecoration(
                            isDense: true,
                            labelText: 'Optional Parcel COD Amount (LKR)',
                            hintText: '0 if pre-paid / no item cash',
                            border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                          ),
                        ),
                        if (_estimate != null) ...[
                          const SizedBox(height: 8),
                          Builder(builder: (_) {
                            final feeVal = (_estimate!['total'] as num?)?.toInt() ?? 180;
                            final codVal = int.tryParse(_codCtrl.text.trim()) ?? 0;
                            final combined = feeVal + (codVal > 0 ? codVal : 0);
                            return Container(
                              padding: const EdgeInsets.all(10),
                              decoration: BoxDecoration(
                                color: const Color(0xFFF8FAFC),
                                borderRadius: BorderRadius.circular(10),
                                border: Border.all(color: const Color(0xFFE2E8F0)),
                              ),
                              child: Column(
                                children: [
                                  Row(
                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                    children: [
                                      const Text('Rider Courier Fee', style: TextStyle(fontSize: 12.5, color: Colors.black54)),
                                      Text('LKR $feeVal', style: const TextStyle(fontWeight: FontWeight.w700)),
                                    ],
                                  ),
                                  if (codVal > 0) ...[
                                    const SizedBox(height: 3),
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                      children: [
                                        const Text('Parcel COD Item Amount', style: TextStyle(fontSize: 12.5, color: Colors.black54)),
                                        Text('LKR $codVal', style: const TextStyle(fontWeight: FontWeight.w700)),
                                      ],
                                    ),
                                  ],
                                  const Divider(height: 10),
                                  Row(
                                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                                    children: [
                                      const Text('Total Cash Payable to Rider', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
                                      Text('LKR $combined', style: const TextStyle(fontWeight: FontWeight.w900, color: Color(0xFF15803D))),
                                    ],
                                  ),
                                ],
                              ),
                            );
                          }),
                        ],
                      ] else
                        Row(
                          children: [
                            Expanded(
                              child: TextField(
                                controller: _promoController,
                                decoration: InputDecoration(
                                  isDense: true,
                                  hintText: 'Promo (ARY50)',
                                  border: OutlineInputBorder(borderRadius: BorderRadius.circular(12)),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            OutlinedButton(
                              onPressed: () {
                                final code = _promoController.text.trim().isEmpty ? 'ARY50' : _promoController.text.trim().toUpperCase();
                                setState(() {
                                  _appliedPromo = _appliedPromo == code ? '' : code;
                                  if (_appliedPromo.isNotEmpty) _promoController.text = _appliedPromo;
                                });
                                _loadFareEstimate();
                              },
                              child: Text(_appliedPromo.isNotEmpty ? 'Remove $_appliedPromo' : 'Use ARY50'),
                            ),
                          ],
                        ),
                      const SizedBox(height: 12),
                      SizedBox(
                        width: double.infinity,
                        height: 50,
                        child: ElevatedButton(
                          style: ElevatedButton.styleFrom(
                            backgroundColor: const Color(0xFF15803D),
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                          ),
                          onPressed: _busy ? null : _bookRide,
                          child: _busy
                              ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                              : Builder(builder: (_) {
                                  final feeVal = (_estimate?['total'] as num?)?.toInt();
                                  final codVal = _serviceMode == 'parcel_delivery' ? (int.tryParse(_codCtrl.text.trim()) ?? 0) : 0;
                                  final grand = feeVal != null ? feeVal + (codVal > 0 ? codVal : 0) : null;
                                  return Text(
                                    _serviceMode == 'parcel_delivery'
                                        ? (grand != null ? 'Send Courier · LKR $grand (Cash)' : 'Confirm & Request Courier')
                                        : (grand != null ? 'Book Ride · LKR $grand (Cash)' : 'Confirm & Request Ride'),
                                    style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                                  );
                                }),
                        ),
                      ),
                    ],
                  ],
                ],
              ),
            );
          },
        ),
      ],
    );
  }

  Widget _buildActiveTripCard(Map<String, dynamic> job) {
    final status = (job['status'] ?? 'requested').toString().toUpperCase().replaceAll('_', ' ');
    final serviceType = job['serviceType']?.toString() ?? 'ride';
    final isShopOrder = serviceType == 'food_delivery';
    final startPin = isShopOrder ? null : (job['startPin'] ?? job['pickupPin'])?.toString();
    final donePin = job['deliveryPin']?.toString();
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFF0F172A),
        borderRadius: BorderRadius.circular(18),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text('● $status', style: const TextStyle(color: Color(0xFF86EFAC), fontWeight: FontWeight.w800, fontSize: 12)),
              Text('LKR ${job['cashAmount'] ?? job['estimatedFareLkr'] ?? ''}', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w900)),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            job['driverName'] != null
                ? '${job['driverName']} · ${_liveDriverEta != null ? "~$_liveDriverEta min away" : "En route"}'
                : 'Offering nearest drivers (15s dispatch)...',
            style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 15),
          ),
          if (isShopOrder && ['accepted', 'arrived_pickup'].contains(job['status'])) ...[
            const SizedBox(height: 4),
            Text(
              job['status'] == 'arrived_pickup'
                  ? 'Rider is at the shop (${job['restaurantName'] ?? 'Mart'}). Shop holds the Pickup PIN.'
                  : 'Rider heading to ${job['restaurantName'] ?? 'the shop'} for pickup.',
              style: const TextStyle(color: Colors.white70, fontSize: 12),
            ),
          ],
          const SizedBox(height: 10),
          Row(
            children: [
              if (startPin != null)
                Expanded(
                  child: Container(
                    padding: const EdgeInsets.all(8),
                    margin: const EdgeInsets.only(right: 6),
                    decoration: BoxDecoration(color: Colors.white12, borderRadius: BorderRadius.circular(10)),
                    child: Column(
                      children: [
                        Text(serviceType == 'parcel_delivery' ? 'SENDER PICKUP PIN' : 'START PIN', style: const TextStyle(color: Colors.white70, fontSize: 10)),
                        Text(startPin, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: 17)),
                      ],
                    ),
                  ),
                ),
              if (donePin != null)
                Expanded(
                  child: Container(
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(color: Colors.white12, borderRadius: BorderRadius.circular(10)),
                    child: Column(
                      children: [
                        Text(
                          serviceType == 'parcel_delivery'
                              ? 'RECIPIENT FINISH PIN'
                              : isShopOrder
                                  ? 'FINISH / DELIVERY PIN (YOURS)'
                                  : 'COMPLETE PIN',
                          style: const TextStyle(color: Colors.white70, fontSize: 10),
                        ),
                        Text(donePin, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: 17)),
                      ],
                    ),
                  ),
                ),
            ],
          ),
          if (['requested', 'broadcasted', 'assigned', 'accepted', 'arrived', 'arrived_pickup'].contains(job['status'])) ...[
            const SizedBox(height: 10),
            TextButton.icon(
              onPressed: _busy ? null : () => _confirmAndCancelJob(job),
              icon: const Icon(Icons.close, color: Colors.redAccent),
              label: Text(
                job['status'] == 'requested' || job['status'] == 'broadcasted'
                    ? 'Cancel Ride Search'
                    : 'Cancel Trip',
                style: const TextStyle(color: Colors.redAccent, fontWeight: FontWeight.w700),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _confirmAndCancelJob(Map<String, dynamic> job) async {
    final reasonCtrl = TextEditingController();
    String selectedQuick = '';
    const reasons = ['Changed my mind', 'Driver taking too long', 'Wrong pickup location'];
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDlg) => AlertDialog(
          title: const Text('Cancel Trip?'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Text('You can cancel before pickup begins.', style: TextStyle(fontSize: 13, color: Colors.black54)),
              const SizedBox(height: 10),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: reasons.map((r) {
                  final active = selectedQuick == r;
                  return ChoiceChip(
                    label: Text(r, style: const TextStyle(fontSize: 12)),
                    selected: active,
                    onSelected: (_) => setDlg(() {
                      selectedQuick = active ? '' : r;
                      reasonCtrl.text = selectedQuick;
                    }),
                  );
                }).toList(),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: reasonCtrl,
                decoration: const InputDecoration(
                  labelText: 'Reason (optional)',
                  hintText: 'Why are you cancelling?',
                  isDense: true,
                ),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep Ride')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Colors.redAccent),
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Yes, Cancel'),
            ),
          ],
        ),
      ),
    );
    if (confirmed != true || !mounted) return;
    final prevActiveJob = _activeJob;
    setState(() {
      _busy = true;
      _activeJob = null;
      _liveDriverLoc = null;
      _liveDriverEta = null;
    });
    try {
      await AryCustomerApi.cancelJob(job['id'].toString(), reason: reasonCtrl.text.trim());
      unawaited(_refreshMyJobs());
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Trip cancelled.')),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() => _activeJob = prevActiveJob);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(e.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }
}
