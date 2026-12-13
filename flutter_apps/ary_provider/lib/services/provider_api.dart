import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

class AryProviderApi {
  static const String baseUrl = String.fromEnvironment(
    'ARY_API_BASE',
    defaultValue: 'https://aryservices.adksoftwares.com',
  );

  static String? token;
  static Map<String, dynamic>? currentUser;
  static io.Socket? _socket;
  static final http.Client _client = http.Client();
  static const Duration _reqTimeout = Duration(seconds: 15);

  static List<dynamic> cachedMartOrders = [];
  static List<dynamic> cachedMartProducts = [];
  static Map<String, dynamic> cachedWallet = {};
  static Map<String, dynamic> cachedCommission = {};
  static Map<String, dynamic> cachedBank = {};
  static Map<String, dynamic> cachedServices = {};
  static List<dynamic> cachedServiceRequests = [];
  static Map<String, dynamic> cachedReviews = {};

  static const Map<String, String> serviceCategories = {
    'electrical-repair': 'Electrical Repair',
    'plumbing': 'Plumbing',
    'food-shops': 'Food Shops',
    'grocery-products': 'Grocery Products',
    'beauty-personal-care': 'Beauty & Personal Care',
    'online-services': 'Online Services',
    'other-services': 'Other Services',
  };

  static Map<String, String> dynamicServiceCategories = Map<String, String>.from(serviceCategories);

  static Future<void> fetchServiceCategories() async {
    try {
      final data = await _request('GET', '/api/service-categories');
      final items = (data['items'] as List<dynamic>?) ?? [];
      if (items.isNotEmpty) {
        final next = <String, String>{};
        for (final item in items) {
          if (item is Map && item['slug'] != null && item['name'] != null) {
            next[item['slug'].toString()] = item['name'].toString();
          }
        }
        if (next.isNotEmpty) dynamicServiceCategories = next;
      }
    } catch (_) {}
  }

  static Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        if (token != null && token!.isNotEmpty) 'Authorization': 'Bearer $token',
      };

  static Future<void> restoreSession() async {
    final prefs = await SharedPreferences.getInstance();
    token = prefs.getString('ary_provider_token');
    final raw = prefs.getString('ary_provider_user');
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
    await prefs.setString('ary_provider_token', newToken);
    await prefs.setString('ary_provider_user', jsonEncode(user));
  }

  static Future<void> clearSession() async {
    token = null;
    currentUser = null;
    cachedMartOrders = [];
    cachedMartProducts = [];
    cachedWallet = {};
    cachedCommission = {};
    cachedBank = {};
    cachedServices = {};
    cachedServiceRequests = [];
    cachedReviews = {};
    disconnectSocket();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('ary_provider_token');
    await prefs.remove('ary_provider_user');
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
    } else if (method == 'PUT') {
      res = await _client.put(uri, headers: _headers, body: body != null ? jsonEncode(body) : null).timeout(_reqTimeout);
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
    final roles = (user['roles'] as List<dynamic>? ?? []).map((e) => e.toString()).toList();
    if (user['accountType'] != 'provider' && !roles.contains('provider')) {
      throw Exception('This account is not registered as an ARY Service Provider.');
    }
    await saveSession(data['token'] as String, user);
    return data;
  }

  static Future<String?> _fetchShieldToken() async {
    try {
      final res = await _client.get(Uri.parse('$baseUrl/api/auth/shield/challenge')).timeout(const Duration(seconds: 6));
      if (res.statusCode < 400 && res.body.isNotEmpty) {
        final data = jsonDecode(res.body) as Map<String, dynamic>;
        return data['token']?.toString();
      }
    } catch (_) {}
    return null;
  }

  static Future<Map<String, dynamic>> registerProvider({
    required String fullName,
    required String phone,
    String email = '',
    required String location,
    required String category,
    String proposedServiceName = '',
    String proposedServiceDescription = '',
    required String operatingMode,
    required String nicNumber,
    String nsnNumber = '',
    String baseCharge = '',
    required String password,
  }) async {
    final shieldToken = await _fetchShieldToken();
    final cleanProposed = proposedServiceName.trim();
    final payload = <String, dynamic>{
      'accountType': 'provider',
      'fullName': fullName.trim(),
      'phone': phone.trim(),
      'location': location.trim(),
      'category': category,
      'categoryName': category == '__new__'
          ? cleanProposed
          : (dynamicServiceCategories[category] ?? serviceCategories[category] ?? 'General Services'),
      if (cleanProposed.isNotEmpty) 'proposedServiceName': cleanProposed,
      if (proposedServiceDescription.trim().isNotEmpty) 'proposedServiceDescription': proposedServiceDescription.trim(),
      'operatingMode': operatingMode,
      'nicNumber': nicNumber.trim(),
      'password': password,
      if (shieldToken != null && shieldToken.isNotEmpty) 'shieldToken': shieldToken,
    };
    if (nsnNumber.trim().isNotEmpty) payload['nsnNumber'] = nsnNumber.trim();
    if (email.trim().isNotEmpty) payload['email'] = email.trim();
    if (baseCharge.trim().isNotEmpty) payload['baseCharge'] = baseCharge.trim();

    return _request('POST', '/api/auth/register', body: payload);
  }

  // ── Realtime Socket.IO ─────────────────────────────────────────────────────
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
      'booking:created',
      'booking:status_updated',
      'booking:quote_sent',
      'booking:quote_decided',
      'booking:reschedule_requested',
      'booking:reschedule_decided',
      'grocery:order_created',
      'grocery:order_updated',
      'provider:status_changed',
    ];
    for (final ev in events) {
      _socket!.on(ev, (_) => onRefresh());
    }
  }

  static void disconnectSocket() {
    _socket?.dispose();
    _socket = null;
  }

  // ── Provider Dashboard & Status ────────────────────────────────────────────
  static Future<Map<String, dynamic>> fetchDashboard() => _request('GET', '/api/provider/dashboard');

  static Future<Map<String, dynamic>> updateStatus({bool? isOnline, String? operatingMode}) {
    return _request('PATCH', '/api/provider/status', body: {
      'isOnline': ?isOnline,
      'operatingMode': ?operatingMode,
    });
  }

  // ── Jobs & Bookings ────────────────────────────────────────────────────────
  static Future<List<dynamic>> fetchJobs({String status = 'all'}) async {
    final q = status == 'all' ? '' : '?status=${Uri.encodeQueryComponent(status)}';
    final data = await _request('GET', '/api/provider/jobs$q');
    return (data['jobs'] as List<dynamic>?) ?? [];
  }

  static Future<void> acceptJob(String id) =>
      _request('POST', '/api/provider/jobs/${Uri.encodeComponent(id)}/accept');

  static Future<void> declineJob(String id, {String reason = ''}) =>
      _request('POST', '/api/provider/jobs/${Uri.encodeComponent(id)}/decline', body: {
        if (reason.trim().isNotEmpty) 'reason': reason.trim(),
      });

  static Future<void> startJob(String id) =>
      _request('POST', '/api/provider/jobs/${Uri.encodeComponent(id)}/start');

  static Future<void> completeJob(String id) =>
      _request('POST', '/api/provider/jobs/${Uri.encodeComponent(id)}/complete');

  static Future<void> sendQuote(String id, int amount, String description) =>
      _request('POST', '/api/bookings/${Uri.encodeComponent(id)}/quote', body: {
        'amount': amount,
        'description': description.trim(),
      });

  static Future<void> recordBookingCashPayment(String id, num amount) =>
      _request('POST', '/api/bookings/${Uri.encodeComponent(id)}/cash-payment', body: {
        'amount': amount,
      });

  static Future<void> decideReschedule(String id, String decision) =>
      _request('PATCH', '/api/bookings/${Uri.encodeComponent(id)}/reschedule', body: {
        'decision': decision,
      });

  // ── Mart / Grocery Orders & Inventory ──────────────────────────────────────
  static Future<List<dynamic>> fetchMartOrders() async {
    final data = await _request('GET', '/api/grocery/orders/provider');
    final list = (data['orders'] as List<dynamic>?) ?? [];
    cachedMartOrders = list;
    return list;
  }

  static Future<void> updateMartOrderStatus(String id, String status) =>
      _request('PATCH', '/api/grocery/orders/${Uri.encodeComponent(id)}/status', body: {
        'status': status,
      });

  static Future<void> recordMartCashPayment(String id, num amount, {required String pin}) =>
      _request('POST', '/api/grocery/orders/${Uri.encodeComponent(id)}/cash-payment', body: {
        'amount': amount,
        'pin': pin.trim(),
      });

  static Future<List<dynamic>> fetchMyProducts() async {
    final data = await _request('GET', '/api/grocery/products/mine');
    final list = (data['products'] as List<dynamic>?) ?? [];
    cachedMartProducts = list;
    return list;
  }

  static Future<void> createProduct(Map<String, dynamic> payload) =>
      _request('POST', '/api/grocery/products', body: payload);

  static Future<void> updateProduct(String id, Map<String, dynamic> payload) =>
      _request('PUT', '/api/grocery/products/${Uri.encodeComponent(id)}', body: payload);

  static Future<void> deleteProduct(String id) =>
      _request('DELETE', '/api/grocery/products/${Uri.encodeComponent(id)}');

  // ── Wallet & Commission Settlements ────────────────────────────────────────
  static Future<Map<String, dynamic>> fetchWallet() async {
    final data = await _request('GET', '/api/provider/wallet');
    cachedWallet = data;
    return data;
  }

  static Future<Map<String, dynamic>> fetchCommissionAccount() async {
    final data = await _request('GET', '/api/partner/commission-account');
    cachedCommission = data;
    return data;
  }

  static Future<Map<String, dynamic>> submitCommissionRemittance(int amount, String bankReference) =>
      _request('POST', '/api/partner/commission-settlements', body: {
        'amount': amount,
        'bankReference': bankReference.trim(),
      });

  static Future<Map<String, dynamic>> fetchBankDetails() async {
    final data = await _request('GET', '/api/providers/profile/bank-details');
    cachedBank = data;
    return data;
  }

  static Future<Map<String, dynamic>> updateBankProfile({
    String? baseCharge,
    String? location,
    String? bankName,
    String? bankAccountName,
    String? bankBranch,
    String? bankAccount,
  }) {
    return _request('PATCH', '/api/providers/profile', body: {
      'baseCharge': ?baseCharge,
      'location': ?location,
      'bankName': ?bankName,
      'bankAccountName': ?bankAccountName,
      'bankBranch': ?bankBranch,
      if (bankAccount != null && bankAccount.isNotEmpty) 'bankAccount': bankAccount,
    });
  }

  // ── Services, Reviews & Notifications ──────────────────────────────────────
  static Future<Map<String, dynamic>> fetchServices() async {
    final data = await _request('GET', '/api/provider/services');
    cachedServices = data;
    return data;
  }

  static Future<void> updateServices({
    List<String>? services,
    String? baseCharge,
    String? callOutFee,
    String? operatingMode,
  }) {
    return _request('PUT', '/api/provider/services', body: {
      'services': ?services,
      'baseCharge': ?baseCharge,
      'callOutFee': ?callOutFee,
      'operatingMode': ?operatingMode,
    });
  }

  static Future<void> requestExtraService({
    required String categorySlug,
    String newCategoryName = '',
    required String serviceName,
    required String description,
    required int baseCharge,
  }) {
    return _request('POST', '/api/providers/services', body: {
      'categorySlug': categorySlug,
      if (newCategoryName.trim().isNotEmpty) 'newCategoryName': newCategoryName.trim(),
      'serviceName': serviceName.trim(),
      'description': description.trim(),
      'baseCharge': baseCharge,
    });
  }

  static Future<List<dynamic>> fetchMyServiceRequests() async {
    final data = await _request('GET', '/api/providers/services/mine');
    final list = (data['requests'] as List<dynamic>?) ?? [];
    cachedServiceRequests = list;
    return list;
  }

  static Future<Map<String, dynamic>> fetchReviews() async {
    final data = await _request('GET', '/api/provider/reviews');
    cachedReviews = data;
    return data;
  }

  static Future<List<dynamic>> fetchNotifications() async {
    final data = await _request('GET', '/api/notifications');
    return (data['notifications'] as List<dynamic>?) ?? [];
  }

  static Future<void> markAllNotificationsRead() => _request('PATCH', '/api/notifications/read-all');
}
