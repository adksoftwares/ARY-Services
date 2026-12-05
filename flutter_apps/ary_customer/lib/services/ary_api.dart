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

  static Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        if (token != null && token!.isNotEmpty) 'Authorization': 'Bearer $token',
      };

  static Future<void> restoreSession() async {
    final prefs = await SharedPreferences.getInstance();
    token = prefs.getString('ary_customer_token');
    final userRaw = prefs.getString('ary_customer_user');
    if (userRaw != null && userRaw.isNotEmpty) {
      try {
        currentUser = jsonDecode(userRaw) as Map<String, dynamic>;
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
    disconnectSocket();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('ary_customer_token');
    await prefs.remove('ary_customer_user');
  }

  static Future<Map<String, dynamic>> login(String identifier, String password) async {
    final res = await http.post(
      Uri.parse('$baseUrl/api/auth/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'identifier': identifier.trim(), 'password': password}),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Login failed');
    }
    await saveSession(data['token'] as String, data['user'] as Map<String, dynamic>);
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
    final res = await http.post(
      Uri.parse('$baseUrl/api/auth/register'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode(payload),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Registration failed');
    }
    if (data['token'] is String && data['user'] is Map) {
      await saveSession(data['token'] as String, Map<String, dynamic>.from(data['user'] as Map));
    }
    return data;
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
    final res = await http.get(uri);
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not load service providers');
    }
    return (data['providers'] as List<dynamic>?) ?? [];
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

    final res = await http.post(
      Uri.parse('$baseUrl/api/bookings'),
      headers: _headers,
      body: jsonEncode(payload),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not submit service booking');
    }
    return data;
  }

  static Future<List<dynamic>> fetchMyBookings() async {
    if (token == null || token!.isEmpty) return [];
    final res = await http.get(Uri.parse('$baseUrl/api/bookings'), headers: _headers);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return (data['bookings'] as List<dynamic>?) ?? [];
  }

  static Future<void> cancelBooking(String bookingId) async {
    final res = await http.patch(
      Uri.parse('$baseUrl/api/bookings/$bookingId/cancel'),
      headers: _headers,
      body: jsonEncode({'reason': 'Customer cancelled via mobile app'}),
    );
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not cancel booking');
    }
  }

  static Future<void> submitBookingReview(String bookingId, int rating, String comment) async {
    final res = await http.post(
      Uri.parse('$baseUrl/api/reviews'),
      headers: _headers,
      body: jsonEncode({'bookingId': bookingId, 'rating': rating, 'comment': comment.trim()}),
    );
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not submit review');
    }
  }

  // ── Grocery & Mart ────────────────────────────────────────────────────────
  static Future<List<dynamic>> fetchGroceryProducts() async {
    final res = await http.get(Uri.parse('$baseUrl/api/grocery/products'));
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return (data['products'] as List<dynamic>?) ?? [];
  }

  static Future<Map<String, dynamic>> placeGroceryOrder({
    required List<Map<String, dynamic>> items,
    required String deliveryAddress,
    required String phone,
    String notes = '',
  }) async {
    final res = await http.post(
      Uri.parse('$baseUrl/api/grocery/orders'),
      headers: _headers,
      body: jsonEncode({
        'items': items,
        'deliveryAddress': deliveryAddress.trim(),
        'phone': phone.trim(),
        'paymentMethod': 'cash_on_delivery',
        'notes': notes.trim(),
      }),
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not place grocery order');
    }
    return data;
  }

  static Future<List<dynamic>> fetchMyGroceryOrders() async {
    if (token == null || token!.isEmpty) return [];
    final res = await http.get(Uri.parse('$baseUrl/api/grocery/orders/mine'), headers: _headers);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return (data['orders'] as List<dynamic>?) ?? [];
  }

  // ── Mobility Rides & Parcels ──────────────────────────────────────────────
  static Future<Map<String, dynamic>> fetchFareEstimate({
    required double pickupLat,
    required double pickupLng,
    required double destinationLat,
    required double destinationLng,
    String vehicleType = 'tuk',
    String promoCode = '',
  }) async {
    final uri = Uri.parse('$baseUrl/api/mobility/fare-estimate').replace(
      queryParameters: {
        'pickupLat': pickupLat.toString(),
        'pickupLng': pickupLng.toString(),
        'destinationLat': destinationLat.toString(),
        'destinationLng': destinationLng.toString(),
        'serviceType': 'ride',
        'vehicleType': vehicleType,
        if (promoCode.isNotEmpty) 'promoCode': promoCode,
      },
    );
    final res = await http.get(uri);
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
    final res = await http.get(uri);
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
    final res = await http.post(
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
    );
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Could not request ride');
    }
    return data;
  }

  static Future<List<dynamic>> fetchMyJobs() async {
    if (token == null || token!.isEmpty) return [];
    final res = await http.get(Uri.parse('$baseUrl/api/my-mobility-jobs'), headers: _headers);
    if (res.statusCode >= 400) return [];
    final data = jsonDecode(res.body) as Map<String, dynamic>;
    return (data['jobs'] as List<dynamic>?) ?? [];
  }

  static Future<void> cancelJob(String jobId) async {
    final res = await http.patch(
      Uri.parse('$baseUrl/api/my-mobility-jobs/$jobId/cancel'),
      headers: _headers,
    );
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not cancel ride');
    }
  }

  static Future<void> rateTrip(String jobId, int rating, String comment) async {
    final res = await http.post(
      Uri.parse('$baseUrl/api/my-mobility-jobs/$jobId/rate'),
      headers: _headers,
      body: jsonEncode({'rating': rating, 'comment': comment}),
    );
    if (res.statusCode >= 400) {
      final data = jsonDecode(res.body) as Map<String, dynamic>;
      throw Exception(data['error'] ?? 'Could not submit rating');
    }
  }

  static void connectSocket({
    void Function(dynamic)? onDriverLocation,
    void Function(dynamic)? onRideMatched,
    void Function(dynamic)? onStatusUpdated,
    void Function(dynamic)? onMatchingProgress,
  }) {
    if (token == null || token!.isEmpty) return;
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
