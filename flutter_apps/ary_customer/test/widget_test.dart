import 'package:flutter_test/flutter_test.dart';
import 'package:ary_customer/main.dart';

void main() {
  testWidgets('ARY Customer app renders Home header', (WidgetTester tester) async {
    await tester.pumpWidget(const AryCustomerApp());
    expect(find.text('ARY Services'), findsOneWidget);
  });
}
