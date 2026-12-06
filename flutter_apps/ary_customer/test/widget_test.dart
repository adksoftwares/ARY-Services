import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ary_customer/main.dart';

void main() {
  testWidgets('ARY Customer app renders Home header and handles step-by-step Back', (WidgetTester tester) async {
    await tester.pumpWidget(const AryCustomerApp());
    expect(find.text('ARY Services'), findsOneWidget);

    // Navigate to Rides tab via bottom NavigationBar
    await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text('Rides')));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Where to?'), findsOneWidget);

    // Pick a quick destination -> moves to Confirm Your Ride step
    await tester.tap(find.text('Colombo 03 (Kollupitiya)'));
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('Confirm Your Ride'), findsOneWidget);

    // Tap Back arrow on Confirm Your Ride -> returns to Where to? search step (NOT exit)
    await tester.tap(find.byIcon(Icons.arrow_back));
    await tester.pump(const Duration(milliseconds: 400));
    expect(find.text('Where to?'), findsOneWidget);
  });
}
