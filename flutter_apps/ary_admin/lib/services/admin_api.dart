import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

class AryAdminApi {
  static const String baseUrl = String.fromEnvironment(
    'ARY_API_BASE',
    defaultValue: 'https://aryservices.adksoftwares.com',
  );

  static String? token;
  static Map<String, dynamic>? currentUser;
  static io.Socket? _socket;
  static final http.Client _client = http.Client();
  static const Duration _reqTimeout = Duration(seconds: 15);
  static Map<String, dynamic> cachedDispatch = {};

  static Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        if (token != null && token!.isNotEmpty) 'Authorization': 'Bearer $token',
      };

  static Future<void> restoreSession() async {
    final prefs = await SharedPreferences.getInstance();
    token = prefs.getString('ary_admin_token');
    final raw = prefs.getString('ary_admin_user');
    if (raw != null && raw.isNotEmpty) {
      try {
        currentUser = jsonDecode(raw) as Map<String, dynamic>;
      } catch (_) {}
    }
  }

  static Future<void> saveSession(String newToken, Map<String, dynamic> user) async {
    token = newToken;
    currentUser = user;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString('ary_admin_token', newToken);
    await prefs.setString('ary_admin_user', jsonEncode(user));
  }

  static Future<void> clearSession() async {
    token = null;
    currentUser = null;
    disconnectSocket();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('ary_admin_token');
    await prefs.remove('ary_admin_user');
  }

  static Future<Map<String, dynamic>> _request(
    String method,
    String path, {
    Map<String, dynamic>? body,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    late final http.Response res;
    if (method == 'GET') {
      res = await _client.get(uri, headers: _headers).timeout(_reqTimeout);
    } else if (method == 'POST') {
      res = await _client.post(uri, headers: _headers, body: body != null ? jsonEncode(body) : null).timeout(_reqTimeout);
    } else if (method == 'PATCH') {
      res = await _client.patch(uri, headers: _headers, body: body != null ? jsonEncode(body) : null).timeout(_reqTimeout);
    } else if (method == 'DELETE') {
      res = await _client.delete(uri, headers: _headers).timeout(_reqTimeout);
    } else {
      throw Exception('Unsupported method $method');
    }

    Map<String, dynamic> data = {};
    if (res.body.isNotEmpty) {
      try {
        final parsed = jsonDecode(res.body);
        if (parsed is Map<String, dynamic>) {
          data = parsed;
        }
      } catch (_) {}
    }
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Request failed (${res.statusCode})');
    }
    return data;
  }

  static Future<Map<String, dynamic>> login(String identifier, String password) async {
    final res = await _client.post(
      Uri.parse('$baseUrl/api/auth/login'),
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'identifier': identifier.trim(), 'password': password}),
    ).timeout(_reqTimeout);
    Map<String, dynamic> data = {};
    if (res.body.isNotEmpty) {
      try {
        final parsed = jsonDecode(res.body);
        if (parsed is Map<String, dynamic>) data = parsed;
      } catch (_) {}
    }
    if (res.statusCode >= 400) {
      throw Exception(data['error'] ?? 'Login failed (${res.statusCode})');
    }
    if (data['token'] is! String || data['user'] is! Map) {
      throw Exception('Unexpected server response during login.');
    }
    final user = Map<String, dynamic>.from(data['user'] as Map);
    if (user['accountType'] != 'admin') {
      throw Exception('Super Admin credentials are required to sign into ARY Admin.');
    }
    await saveSession(data['token'] as String, user);
    return data;
  }

  static bool get _socketEnabled =>
      const bool.fromEnvironment('ARY_ENABLE_SOCKET', defaultValue: false) ||
      !(baseUrl.contains('vercel.app') || baseUrl.contains('aryservices.adksoftwares.com'));

  static void connectSocket({required void Function() onRefresh}) {
    disconnectSocket();
    if (!_socketEnabled || token == null || token!.isEmpty) return;

    _socket = io.io(
      baseUrl,
      io.OptionBuilder()
          .setTransports(['websocket', 'polling'])
          .setAuth({'token': token})
          .enableReconnection()
          .build(),
    );

    const events = [
      'driver:application_created',
      'user:role_application_created',
      'user:registered',
      'user:status_changed',
      'driver:location_updated',
      'job:dispatched',
      'booking:created',
      'booking:cash_collected',
      'grocery:order_updated',
      'driver:job_updated',
      'dispute:raised',
      'provider:service_request_created',
    ];
    for (final ev in events) {
      _socket!.on(ev, (_) => onRefresh());
    }
  }

  static void disconnectSocket() {
    _socket?.dispose();
    _socket = null;
  }

  // ── Executive Overview & Operations ────────────────────────────────────────
  static Future<Map<String, dynamic>> fetchExecutiveDashboard() =>
      _request('GET', '/api/admin/executive-dashboard');

  static Future<Map<String, dynamic>> fetchVerificationQueue() =>
      _request('GET', '/api/admin/verification-queue');

  static Future<List<dynamic>> fetchUsers() async {
    final data = await _request('GET', '/api/admin/users');
    return (data['users'] as List<dynamic>?) ?? [];
  }

  static Future<void> updateUserStatus(String userId, String status, {String reason = ''}) =>
      _request('PATCH', '/api/admin/users/${Uri.encodeComponent(userId)}/status', body: {
        'status': status,
        if (reason.trim().isNotEmpty) 'reason': reason.trim(),
      });

  static Future<void> resetUserPassword(String userId, String newPassword) =>
      _request('POST', '/api/admin/users/${Uri.encodeComponent(userId)}/reset-password', body: {
        'newPassword': newPassword,
      });

  static Future<void> deleteUser(String userId) =>
      _request('DELETE', '/api/admin/users/${Uri.encodeComponent(userId)}');

  // ── Applications & Service Requests ────────────────────────────────────────
  static Future<List<dynamic>> fetchDriverApplications() async {
    final data = await _request('GET', '/api/admin/driver-applications');
    return (data['applications'] as List<dynamic>?) ?? [];
  }

  static Future<void> decideDriverApp(String id, String status, {String reason = ''}) =>
      _request('PATCH', '/api/admin/driver-applications/${Uri.encodeComponent(id)}', body: {
        'status': status,
        if (reason.trim().isNotEmpty) 'reason': reason.trim(),
      });

  static Future<List<dynamic>> fetchRoleApplications() async {
    final data = await _request('GET', '/api/admin/role-applications');
    return (data['applications'] as List<dynamic>?) ?? [];
  }

  static Future<void> decideRoleApp(String userId, String role, String status, {String reason = ''}) =>
      _request('PATCH', '/api/admin/role-applications/${Uri.encodeComponent(userId)}/${Uri.encodeComponent(role)}', body: {
        'status': status,
        if (reason.trim().isNotEmpty) 'reason': reason.trim(),
      });

  static Future<List<dynamic>> fetchProviderServiceRequests() async {
    final data = await _request('GET', '/api/admin/provider-service-requests');
    return (data['requests'] as List<dynamic>?) ?? [];
  }

  static Future<void> decideServiceRequest(String userId, String requestId, String status) =>
      _request('PATCH', '/api/admin/provider-service-requests/${Uri.encodeComponent(userId)}/${Uri.encodeComponent(requestId)}', body: {
        'status': status,
      });

  // ── Live Dispatch ──────────────────────────────────────────────────────────
  static Future<Map<String, dynamic>> fetchDispatch() async {
    final data = await _request('GET', '/api/admin/driver-dispatch');
    cachedDispatch = data;
    return data;
  }

  // ── Cash Payments, Commission Settlements, Payouts & Disputes ──────────────
  static Future<Map<String, dynamic>> fetchCashPayments() =>
      _request('GET', '/api/admin/cash-payments');

  static Future<Map<String, dynamic>> fetchCommissionSettlements() =>
      _request('GET', '/api/admin/commission-settlements');

  static Future<void> reviewCommissionSettlement(String id, String decision, {String reviewNote = ''}) =>
      _request('PATCH', '/api/admin/commission-settlements/${Uri.encodeComponent(id)}', body: {
        'decision': decision,
        if (reviewNote.trim().isNotEmpty) 'reviewNote': reviewNote.trim(),
      });

  static Future<Map<String, dynamic>> fetchPayoutPreview() =>
      _request('GET', '/api/admin/payouts/preview');

  static Future<Map<String, dynamic>> preparePayoutManifest() =>
      _request('POST', '/api/admin/payouts/settle', body: {'minThreshold': 1000});

  static Future<List<dynamic>> fetchBookings() async {
    final data = await _request('GET', '/api/bookings');
    return (data['bookings'] as List<dynamic>?) ?? [];
  }

  static Future<void> arbitrateBooking(String id, String action, String notes) =>
      _request('POST', '/api/admin/bookings/${Uri.encodeComponent(id)}/arbitrate', body: {
        'action': action,
        'notes': notes.trim(),
      });

  static Future<List<dynamic>> fetchAuditLog() async {
    final data = await _request('GET', '/api/admin/audit-log');
    return (data['events'] as List<dynamic>?) ?? [];
  }
}
