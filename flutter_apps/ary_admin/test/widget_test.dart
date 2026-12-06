import 'package:flutter_test/flutter_test.dart';
import 'package:ary_admin/main.dart';

void main() {
  testWidgets('ARY Admin app renders Super Admin landing header', (WidgetTester tester) async {
    await tester.pumpWidget(const AryAdminApp());
    expect(find.text('ARY Admin'), findsOneWidget);
    expect(find.text('Sign In to Admin Console'), findsOneWidget);
  });
}
