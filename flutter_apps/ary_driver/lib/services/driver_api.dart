import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

class AryDriverApi {
  static const String baseUrl = String.fromEnvironment(
    'ARY_API_BASE',
    defaultValue: 'https://aryservices.adksoftwares.com',
  );

  static String? token;
  static Map<String, dynamic>? currentUser;
  static io.Socket? _socket;
  static final http.Client _client = http.Client();
  static const Duration _reqTimeout = Duration(seconds: 15);
  static Map<String, dynamic> cachedJobsData = {};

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
    token = prefs.getString('ary_driver_token');
    final userRaw = prefs.getString('ary_driver_user');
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
    await prefs.setString('ary_driver_token', newToken);
    await prefs.setString('ary_driver_user', jsonEncode(user));
  }

  static Future<void> clearSession() async {
    token = null;
    currentUser = null;
    cachedJobsData = {};
    disconnectSocket();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('ary_driver_token');
    await prefs.remove('ary_driver_user');
  }

  static Future<Map<String, dynamic>> login(String identifier, String password) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/auth/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'identifier': identifier.trim(), 'password': password}),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Login failed (${res.statusCode})');
    if (data['token'] is! String || data['user'] is! Map) {
      throw Exception('Unexpected server response during login.');
    }
    final user = Map<String, dynamic>.from(data['user'] as Map);
    final roles = (user['roles'] as List<dynamic>? ?? []).map((e) => e.toString()).toList();
    if (user['accountType'] != 'driver' && !roles.contains('driver')) {
      throw Exception('Driver partner credentials are required to sign into ARY Driver.');
    }
    await saveSession(data['token'] as String, user);
    return data;
  }

  static Future<Map<String, dynamic>> registerDriver({
    required String fullName,
    required String phone,
    required String location,
    required String nicNumber,
    required List<String> driverServices,
    required String password,
    String email = '',
  }) async {
    final payload = <String, dynamic>{
      'accountType': 'driver',
      'fullName': fullName.trim(),
      'phone': phone.trim(),
      'location': location.trim(),
      'nicNumber': nicNumber.trim(),
      'driverServices': driverServices,
      'password': password,
    };
    if (email.trim().isNotEmpty) payload['email'] = email.trim();
    final res = await _client.post(
      Uri.parse('$baseUrl/api/auth/register'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode(payload),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Driver registration failed');
    return data;
  }

  static Future<Map<String, dynamic>> fetchDriverJobs() async {
    final res = await _client.get(Uri.parse('$baseUrl/api/driver-jobs'), headers: _headers).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Failed to load driver jobs');
    cachedJobsData = data;
    return data;
  }

  static Future<Map<String, dynamic>> savePresence({
    required bool online,
    double? lat,
    double? lng,
    double? heading,
    double? speedKmh,
    double? accuracyM,
  }) async {
    final payload = <String, dynamic>{'online': online};
    if (lat != null && lng != null) {
      payload['lat'] = lat;
      payload['lng'] = lng;
    }
    if (heading != null) payload['heading'] = heading;
    if (speedKmh != null) payload['speedKmh'] = speedKmh;
    if (accuracyM != null) payload['accuracyM'] = accuracyM;
    final res = await _client.patch(
      Uri.parse('$baseUrl/api/driver-presence'),
      headers: _headers,
      body: jsonEncode(payload),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Presence update failed');
    return data;
  }

  static Future<void> claimJob(String jobId) async {
    final res = await _client.post(Uri.parse('$baseUrl/api/driver-jobs/$jobId/claim'), headers: _headers).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Claim failed');
  }

  static Future<void> declineJob(String jobId) async {
    _socket?.emit('offer:decline', {'jobId': jobId});
    await _client.post(Uri.parse('$baseUrl/api/driver-jobs/$jobId/decline'), headers: _headers).timeout(_reqTimeout);
  }

  static Future<Map<String, dynamic>> cancelJob(String jobId, {String reason = ''}) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/api/driver-jobs/$jobId/cancel'),
      headers: _headers,
      body: jsonEncode({
        if (reason.trim().isNotEmpty) 'reason': reason.trim(),
      }),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Could not cancel trip');
    return data;
  }

  static Future<void> updateStatus(String jobId, String status) async {
    final res = await _client.patch(
      Uri.parse('$baseUrl/api/driver-jobs/$jobId/status'),
      headers: _headers,
      body: jsonEncode({'status': status}),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Status update failed');
  }

  static Future<void> verifyPickup(String jobId, String pin) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/driver-jobs/$jobId/verify-pickup'),
      headers: _headers,
      body: jsonEncode({'pin': pin}),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Invalid pickup PIN');
  }

  static Future<void> verifyDelivery(String jobId, String pin, double cashAmount) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/driver-jobs/$jobId/verify-delivery'),
      headers: _headers,
      body: jsonEncode({'pin': pin, 'cashReceived': true, 'cashAmount': cashAmount}),
    ).timeout(_reqTimeout);
    final data = _parseMap(res.body);
    if (res.statusCode >= 400) throw Exception(data['error'] ?? 'Completion verification failed');
  }

  static bool get _socketEnabled =>
      const bool.fromEnvironment('ARY_ENABLE_SOCKET', defaultValue: false) ||
      !(baseUrl.contains('vercel.app') || baseUrl.contains('aryservices.adksoftwares.com'));

  static void connectSocket({
    void Function(dynamic)? onNewOffer,
    void Function(dynamic)? onOfferCleared,
    void Function(dynamic)? onOfferExpired,
    void Function(dynamic)? onRideUpdated,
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
    if (onNewOffer != null) socket.on('offer:new', onNewOffer);
    if (onOfferCleared != null) socket.on('offer:cleared', onOfferCleared);
    if (onOfferExpired != null) socket.on('offer:expired', onOfferExpired);
    if (onRideUpdated != null) socket.on('ride:status_updated', onRideUpdated);
  }

  static void emitTelemetry({
    required double lat,
    required double lng,
    double heading = 0,
    double speedKmh = 0,
    double? accuracyM,
  }) {
    final payload = <String, dynamic>{
      'lat': lat,
      'lng': lng,
      'heading': heading,
      'speedKmh': speedKmh,
    };
    if (accuracyM != null) payload['accuracyM'] = accuracyM;
    _socket?.emit('driver:gps', payload);
  }

  static void disconnectSocket() {
    _socket?.dispose();
    _socket = null;
  }
}
