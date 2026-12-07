import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

class AryCustomerApi {
  static const String baseUrl = String.fromEnvironment(
    'ARY_API_BASE',
    defaultValue: 'https://aryservices.adksoftwares.com',
  );

  static String? token;
  static Map<String, dynamic>? currentUser;
  static io.Socket? _socket;
  static final http.Client _client = http.Client();
  static const Duration _reqTimeout = Duration(seconds: 15);

  static List<dynamic> cachedProviders = [];
  static List<dynamic> cachedGroceryProducts = [];
  static List<dynamic> cachedMyBookings = [];
  static List<dynamic> cachedMyJobs = [];
  static List<dynamic> cachedMyGroceryOrders = [];

  static Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        if (token != null && token!.isNotEmpty) 'Authorization': 'Bearer $token',
      };

  static Map<String, dynamic> _parseMap(String body) {
    if (body.isEmpty) return {};
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map<String, dynamic>) return decoded;
    } catch (_) {}
    return {};
  }

  static Future<void> restoreSession() async {
    final prefs = await SharedPreferences.getInstance();
    token = prefs.getString('ary_customer_token');
    final userRaw = prefs.getString('ary_customer_user');
    if (userRaw != null && userRaw.isNotEmpty) {
      try {
        currentUser = jsonDecode(userRaw) as Map<String, dynamic>;
      } catch (_) {}
    }
    final provRaw = prefs.getString('ary_cache_providers');
    if (provRaw != null && provRaw.isNotEmpty) {
      try {
        final list = jsonDecode(provRaw);
        if (list is List) cachedProviders = list;
      } catch (_) {}
    }
    final prodRaw = prefs.getString('ary_cache_grocery_products');
    if (prodRaw != null && prodRaw.isNotEmpty) {
      try {
        final list = jsonDecode(prodRaw);
        if (list is List) cachedGroceryProducts = list;
      } catch (_) {}
    }
  }

  static Future<void> saveSession(String newToken, Map<String, dynamic> user) async {
    token = newToken;
    currentUser = user;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('ary_customer_token', newToken);
    await prefs.setString('ary_customer_user', jsonEncode(user));
  }

  static Future<void> clearSession() async {
    token = null;
    currentUser = null;
    cachedMyBookings = [];
    cachedMyJobs = [];
    cachedMyGroceryOrders = [];
    disconnectSocket();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('ary_customer_token');
    await prefs.remove('ary_customer_user');
  }

  static Future<Map<String, dynamic>> login(String identifier, String password) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/auth/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'identifier': identifier.trim(), 'password': password}),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Login failed (${res.statusCode})');
    }
    if (data['token'] is! String || data['user'] is! Map) {
      throw Exception('Unexpected server response during login.');
    }
    await saveSession(data['token'] as String, Map<String, dynamic>.from(data['user'] as Map));
    return data;
  }

  static Future<Map<String, dynamic>> registerCustomer({
    required String fullName,
    required String phone,
    String email = '',
    String location = '',
    required String password,
  }) async {
    final payload = <String, dynamic>{
      'accountType': 'customer',
      'fullName': fullName.trim(),
      'phone': phone.trim(),
      'location': location.trim(),
      'password': password,
    };
    if (email.trim().isNotEmpty) payload['email'] = email.trim();
    final res = await _client.post(
      Uri.parse('$baseUrl/api/auth/register'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode(payload),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Registration failed (${res.statusCode})');
    }
    if (data['token'] is String && data['user'] is Map) {
      await saveSession(data['token'] as String, Map<String, dynamic>.from(data['user'] as Map));
    }
    return data;
  }

  // ── Location Autocomplete & Reverse Geocoding ─────────────────────────────
  static Future<List<Map<String, dynamic>>> searchLocations(
    String query, {
    double? lat,
    double? lng,
  }) async {
    final clean = query.trim();
    if (clean.length < 2) return [];
    final results = <Map<String, dynamic>>[];
    final seen = <String>{};

    void addItem(Map<String, dynamic> item) {
      final pLat = (item['lat'] as num?)?.toDouble();
      final pLng = (item['lng'] as num?)?.toDouble();
      final name = (item['name'] ?? item['displayName'] ?? '').toString().trim();
      if (pLat == null || pLng == null || name.isEmpty) return;
      final key = '${name.toLowerCase()}@${pLat.toStringAsFixed(3)},${pLng.toStringAsFixed(3)}';
      if (seen.add(key)) {
        results.add({
          'name': name,
          'displayName': (item['displayName'] ?? name).toString(),
          'lat': pLat,
          'lng': pLng,
        });
      }
    }

    try {
      final params = <String, String>{'q': clean};
      if (lat != null && lng != null) {
        params['lat'] = lat.toString();
        params['lng'] = lng.toString();
      }
      final uri = Uri.parse('$baseUrl/api/geo/search').replace(queryParameters: params);
      final res = await _client.get(uri).timeout(const Duration(seconds: 4));
      if (res.statusCode < 400 && res.body.isNotEmpty) {
        final data = jsonDecode(res.body) as Map<String, dynamic>;
        for (final item in (data['results'] as List<dynamic>? ?? [])) {
          if (item is Map) addItem(Map<String, dynamic>.from(item));
        }
      }
    } catch (_) {}

    if (results.length < 4) {
      try {
        final bLat = lat ?? 7.8731;
        final bLng = lng ?? 80.7718;
        final uri = Uri.parse('https://photon.komoot.io/api/').replace(queryParameters: {
          'q': clean,
          'lat': bLat.toString(),
          'lon': bLng.toString(),
          'limit': '10',
          'lang': 'en',
        });
        final res = await _client.get(uri, headers: {'User-Agent': 'ARY-Customer-App/2.0'}).timeout(const Duration(seconds: 4));
        if (res.statusCode < 400 && res.body.isNotEmpty) {
          final data = jsonDecode(res.body) as Map<String, dynamic>;
          for (final feat in (data['features'] as List<dynamic>? ?? [])) {
            if (feat is! Map) continue;
            final props = (feat['properties'] as Map?) ?? {};
            final coords = (feat['geometry'] as Map?)?['coordinates'] as List<dynamic>?;
            if (coords == null || coords.length < 2) continue;
            final fLng = (coords[0] as num?)?.toDouble();
            final fLat = (coords[1] as num?)?.toDouble();
            if (fLat == null || fLng == null) continue;
            final cc = (props['countrycode'] ?? '').toString().toUpperCase();
            final inLk = cc == 'LK' || (fLat >= 5.8 && fLat <= 10.1 && fLng >= 79.4 && fLng <= 82.2);
            if (!inLk) continue;
            final primary = (props['name'] ?? props['street'] ?? props['locality'] ?? props['city'] ?? clean).toString();
            final parts = <String>[
              primary,
              if ((props['street'] ?? '').toString().isNotEmpty && props['street'].toString() != primary) props['street'].toString(),
              if ((props['district'] ?? props['locality'] ?? '').toString().isNotEmpty) (props['district'] ?? props['locality']).toString(),
              if ((props['city'] ?? '').toString().isNotEmpty) props['city'].toString(),
              if ((props['state'] ?? '').toString().isNotEmpty) props['state'].toString(),
            ];
            addItem({
              'name': primary,
              'displayName': parts.toSet().join(', '),
              'lat': fLat,
              'lng': fLng,
            });
          }
        }
      } catch (_) {}
    }

    return results;
  }

  static Future<String?> reverseGeocode(double lat, double lng) async {
    try {
      final uri = Uri.parse('$baseUrl/api/geo/reverse').replace(queryParameters: {
        'lat': lat.toString(),
        'lng': lng.toString(),
      });
      final res = await _client.get(uri).timeout(const Duration(seconds: 4));
      if (res.statusCode < 400 && res.body.isNotEmpty) {
        final data = jsonDecode(res.body) as Map<String, dynamic>;
        final addr = data['address']?.toString().trim();
        if (addr != null && addr.isNotEmpty) return addr;
      }
    } catch (_) {}
    return null;
  }

  // ── Home & Verified Service Providers ──────────────────────────────────────
  static Future<List<dynamic>> fetchProviders({
    String category = 'all',
    String query = '',
    double? lat,
    double? lng,
  }) async {
    final params = <String, String>{};
    if (category.isNotEmpty && category != 'all') params['category'] = category;
    if (query.trim().isNotEmpty) params['query'] = query.trim();
    if (lat != null && lng != null) {
      params['lat'] = lat.toString();
      params['lng'] = lng.toString();
    }
    final uri = Uri.parse('$baseUrl/api/providers').replace(queryParameters: params.isEmpty ? null : params);
    final res = await _client.get(uri).timeout(_reqTimeout);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not load service providers');
    }
    final list = (data['providers'] as List<dynamic>?) ?? [];
    if (category == 'all' && query.trim().isEmpty && lat == null && lng == null) {
      cachedProviders = list;
      SharedPreferences.getInstance().then((p) => p.setString('ary_cache_providers', jsonEncode(list))).catchError((_) => false);
    }
    return list;
  }

  static Future<Map<String, dynamic>> createBooking({
    required String providerId,
    required String categorySlug,
    String? serviceId,
    required String serviceAddress,
    required String bookingDate,
    required String bookingTime,
    required String problemDescription,
  }) async {
    final payload = <String, dynamic>{
      'providerId': providerId,
      'categorySlug': categorySlug,
      'serviceAddress': serviceAddress.trim(),
      'bookingDate': bookingDate,
      'bookingTime': bookingTime,
      'problemDescription': problemDescription.trim(),
      'paymentMethod': 'cash',
    };
    if (serviceId != null && serviceId.isNotEmpty) payload['serviceId'] = serviceId;

    final res = await _client.post(
      Uri.parse('$baseUrl/api/bookings'),
      headers: _headers,
      body: jsonEncode(payload),
    ).timeout(_reqTimeout);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not submit service booking');
    }
    return data;
  }

  static Future<List<dynamic>> fetchMyBookings() async {
    if (token == null || token!.isEmpty) return [];
    final res = await _client.get(Uri.parse('$baseUrl/api/bookings'), headers: _headers).timeout(_reqTimeout);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final list = (data['bookings'] as List<dynamic>?) ?? [];
    cachedMyBookings = list;
    return list;
  }

  static Future<void> cancelBooking(String bookingId) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/api/bookings/$bookingId/cancel'),
      headers: _headers,
      body: jsonEncode({'reason': 'Customer cancelled via mobile app'}),
    ).timeout(_reqTimeout);
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not cancel booking');
    }
  }

  static Future<void> submitBookingReview(String bookingId, int rating, String comment) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/reviews'),
      headers: _headers,
      body: jsonEncode({'bookingId': bookingId, 'rating': rating, 'comment': comment.trim()}),
    ).timeout(_reqTimeout);
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not submit review');
    }
  }

  // ── Grocery & Mart ────────────────────────────────────────────────────────
  static Future<List<dynamic>> fetchGroceryProducts() async {
    final res = await _client.get(Uri.parse('$baseUrl/api/grocery/products')).timeout(_reqTimeout);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final list = (data['products'] as List<dynamic>?) ?? [];
    cachedGroceryProducts = list;
    SharedPreferences.getInstance().then((p) => p.setString('ary_cache_grocery_products', jsonEncode(list))).catchError((_) => false);
    return list;
  }

  static Future<int> fetchGroceryDeliveryQuote({
    String? providerId,
    double? destinationLat,
    double? destinationLng,
  }) async {
    try {
      final params = <String, String>{};
      if (providerId != null && providerId.isNotEmpty) params['providerId'] = providerId;
      if (destinationLat != null && destinationLng != null) {
        params['destinationLat'] = destinationLat.toString();
        params['destinationLng'] = destinationLng.toString();
      }
      final uri = Uri.parse('$baseUrl/api/grocery/delivery-quote').replace(queryParameters: params.isEmpty ? null : params);
      final res = await _client.get(uri).timeout(_reqTimeout);
      if (res.statusCode < 400) {
        final data = jsonDecode(res.body) as Map<String, dynamic>;
        final fee = data['deliveryFee'];
        if (fee is num && fee > 0) return fee.round();
      }
    } catch (_) {}
    return 200;
  }

  static Future<Map<String, dynamic>> placeGroceryOrder({
    required List<Map<String, dynamic>> items,
    required String deliveryAddress,
    required String phone,
    String notes = '',
  }) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/grocery/orders'),
      headers: _headers,
      body: jsonEncode({
        'items': items,
        'deliveryAddress': deliveryAddress.trim(),
        'phone': phone.trim(),
        'paymentMethod': 'cash_on_delivery',
        'notes': notes.trim(),
      }),
    ).timeout(_reqTimeout);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not place grocery order');
    }
    return data;
  }

  static Future<Map<String, dynamic>> cancelGroceryOrder(String orderId) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/api/grocery/orders/$orderId/cancel'),
      headers: _headers,
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not cancel grocery order');
    }
    return data;
  }

  static Future<List<dynamic>> fetchMyGroceryOrders() async {
    if (token == null || token!.isEmpty) return [];
    final res = await _client.get(Uri.parse('$baseUrl/api/grocery/orders/mine'), headers: _headers).timeout(_reqTimeout);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final list = (data['orders'] as List<dynamic>?) ?? [];
    cachedMyGroceryOrders = list;
    return list;
  }

  // ── Mobility Rides & Parcels ──────────────────────────────────────────────
  static Future<Map<String, dynamic>> fetchFareEstimate({
    required double pickupLat,
    required double pickupLng,
    required double destinationLat,
    required double destinationLng,
    String serviceType = 'ride',
    String vehicleType = 'tuk',
    String promoCode = '',
  }) async {
    final uri = Uri.parse('$baseUrl/api/mobility/fare-estimate').replace(
      queryParameters: {
        'pickupLat': pickupLat.toString(),
        'pickupLng': pickupLng.toString(),
        'destinationLat': destinationLat.toString(),
        'destinationLng': destinationLng.toString(),
        'serviceType': serviceType == 'parcel_delivery' ? 'parcel_delivery' : 'ride',
        'vehicleType': vehicleType,
        if (promoCode.isNotEmpty) 'promoCode': promoCode,
      },
    );
    final res = await _client.get(uri).timeout(_reqTimeout);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not calculate fare');
    }
    return data;
  }

  static Future<List<dynamic>> fetchNearbyDrivers(double lat, double lng) async {
    final uri = Uri.parse('$baseUrl/api/mobility/nearby-drivers').replace(
      queryParameters: {'lat': lat.toString(), 'lng': lng.toString()},
    );
    final res = await _client.get(uri).timeout(_reqTimeout);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return (data['drivers'] as List<dynamic>?) ?? [];
  }

  static Future<Map<String, dynamic>> bookRide({
    required String pickupAddress,
    required String destinationAddress,
    required double pickupLat,
    required double pickupLng,
    required double destinationLat,
    required double destinationLng,
    required String vehicleType,
    String promoCode = '',
  }) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/ride-trips'),
      headers: _headers,
      body: jsonEncode({
        'pickupAddress': pickupAddress,
        'destinationAddress': destinationAddress,
        'pickupLat': pickupLat,
        'pickupLng': pickupLng,
        'destinationLat': destinationLat,
        'destinationLng': destinationLng,
        'vehicleType': vehicleType,
        'passengerCount': 1,
        if (promoCode.isNotEmpty) 'promoCode': promoCode,
      }),
    ).timeout(_reqTimeout);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not request ride');
    }
    return data;
  }

  static Future<Map<String, dynamic>> bookParcel({
    required String pickupAddress,
    required String destinationAddress,
    required double pickupLat,
    required double pickupLng,
    required double destinationLat,
    required double destinationLng,
    required String pickupContact,
    required String recipientContact,
    required double weightKg,
    String vehicleType = 'bike',
    int itemAmount = 0,
    String notes = '',
  }) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/parcels'),
      headers: _headers,
      body: jsonEncode({
        'pickupAddress': pickupAddress,
        'destinationAddress': destinationAddress,
        'pickupLat': pickupLat,
        'pickupLng': pickupLng,
        'destinationLat': destinationLat,
        'destinationLng': destinationLng,
        'pickupContact': pickupContact.trim(),
        'recipientContact': recipientContact.trim(),
        'weightKg': weightKg,
        'vehicleType': vehicleType,
        'itemAmount': itemAmount,
        if (notes.trim().isNotEmpty) 'notes': notes.trim(),
      }),
    ).timeout(_reqTimeout);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not request courier delivery');
    }
    return data;
  }

  static Future<List<dynamic>> fetchMyJobs() async {
    if (token == null || token!.isEmpty) return [];
    final res = await _client.get(Uri.parse('$baseUrl/api/my-mobility-jobs'), headers: _headers).timeout(_reqTimeout);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    final list = (data['jobs'] as List<dynamic>?) ?? [];
    cachedMyJobs = list;
    return list;
  }

  static Future<void> prefetchAll() async {
    await Future.wait([
      fetchProviders().catchError((_) => cachedProviders),
      fetchGroceryProducts().catchError((_) => cachedGroceryProducts),
      if (token != null && token!.isNotEmpty) ...[
        fetchMyBookings().catchError((_) => cachedMyBookings),
        fetchMyJobs().catchError((_) => cachedMyJobs),
        fetchMyGroceryOrders().catchError((_) => cachedMyGroceryOrders),
      ],
    ]);
  }

  static Future<void> cancelJob(String jobId, {String reason = ''}) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/api/my-mobility-jobs/$jobId/cancel'),
      headers: _headers,
      body: jsonEncode({
        if (reason.trim().isNotEmpty) 'reason': reason.trim(),
      }),
    ).timeout(_reqTimeout);
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not cancel ride');
    }
  }

  static Future<void> rateTrip(String jobId, int rating, String comment) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/my-mobility-jobs/$jobId/rate'),
      headers: _headers,
      body: jsonEncode({'rating': rating, 'comment': comment}),
    ).timeout(_reqTimeout);
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not submit rating');
    }
  }

  static bool get _socketEnabled =>
      const bool.fromEnvironment('ARY_ENABLE_SOCKET', defaultValue: false) ||
      !(baseUrl.contains('vercel.app') || baseUrl.contains('aryservices.adksoftwares.com'));

  static void connectSocket({
    void Function(dynamic)? onDriverLocation,
    void Function(dynamic)? onRideMatched,
    void Function(dynamic)? onStatusUpdated,
    void Function(dynamic)? onMatchingProgress,
  }) {
    if (!_socketEnabled || token == null || token!.isEmpty) return;
    disconnectSocket();
    final socket = io.io(
      baseUrl,
      io.OptionBuilder()
          .setTransports(['websocket', 'polling'])
          .setAuth({'token': token})
          .enableAutoConnect()
          .build(),
    );
    _socket = socket;
    if (onDriverLocation != null) socket.on('driver:location_updated', onDriverLocation);
    if (onRideMatched != null) socket.on('ride:matched', onRideMatched);
    if (onStatusUpdated != null) socket.on('ride:status_updated', onStatusUpdated);
    if (onMatchingProgress != null) socket.on('matching:progress', onMatchingProgress);
  }

  static void subscribeToRide(String jobId) {
    _socket?.emit('ride:subscribe', {'jobId': jobId});
  }

  static void disconnectSocket() {
    _socket?.dispose();
    _socket = null;
  }
}
