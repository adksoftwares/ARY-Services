import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ary_customer/main.dart';

void main() {
  testWidgets('ARY Customer app renders Home, Services, Mart, Activity tabs', (WidgetTester tester) async {
    await tester.pumpWidget(const AryCustomerApp());
    expect(find.text('ARY Services'), findsOneWidget);
    expect(find.descendant(of: find.byType(NavigationBar), matching: find.text('Services')), findsOneWidget);
    expect(find.descendant(of: find.byType(NavigationBar), matching: find.text('Mart')), findsOneWidget);
    expect(find.descendant(of: find.byType(NavigationBar), matching: find.text('Activity')), findsOneWidget);
    expect(find.descendant(of: find.byType(NavigationBar), matching: find.text('Rides')), findsNothing);
  });
}
