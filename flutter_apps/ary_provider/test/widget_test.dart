import 'package:flutter_test/flutter_test.dart';
import 'package:ary_provider/main.dart';

void main() {
  testWidgets('ARY Provider app renders Partner Hub landing header', (WidgetTester tester) async {
    await tester.pumpWidget(const AryProviderApp());
    expect(find.text('ARY Provider'), findsOneWidget);
    expect(find.text('Sign In to Partner Hub'), findsOneWidget);
  });
}
