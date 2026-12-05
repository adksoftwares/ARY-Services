import 'package:flutter_test/flutter_test.dart';
import 'package:ary_driver/main.dart';

void main() {
  testWidgets('ARY Driver app renders Cockpit bar', (WidgetTester tester) async {
    await tester.pumpWidget(const AryDriverApp());
    expect(find.text('ARY Driver Cockpit'), findsOneWidget);
  });
}
