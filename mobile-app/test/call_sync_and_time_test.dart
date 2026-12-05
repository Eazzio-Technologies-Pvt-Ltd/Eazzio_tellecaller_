import 'package:flutter_test/flutter_test.dart';
import 'package:eazzio_telecaller/services/call_sync/phone_normalizer.dart';
import 'package:eazzio_telecaller/services/call_sync/call_sync_module.dart';

void main() {
  group('normalizePhoneNumber', () {
    test('strips +91, 91, leading 0, spaces and dashes', () {
      expect(normalizePhoneNumber('+91 98765 43210'), '9876543210');
      expect(normalizePhoneNumber('09876543210'), '9876543210');
      expect(normalizePhoneNumber('91-98765-43210'), '9876543210');
      expect(normalizePhoneNumber('00919876543210'), '9876543210');
      expect(normalizePhoneNumber('9876543210'), '9876543210');
      expect(normalizePhoneNumber(''), '');
    });
  });

  group('normalizeDialablePhoneNumber', () {
    test('preserves country code and removes formatting', () {
      expect(normalizeDialablePhoneNumber('+91 98765-43210'), '+919876543210');
      expect(normalizeDialablePhoneNumber('98765 43210'), '9876543210');
      expect(normalizeDialablePhoneNumber('0091-98765-43210'), '+919876543210');
      expect(normalizeDialablePhoneNumber('+1 (415) 555-0123'), '+14155550123');
    });

    test('rejects invalid numbers instead of stripping arbitrary text', () {
      expect(normalizeDialablePhoneNumber('abc 9876543210'), '');
      expect(normalizeDialablePhoneNumber('12345'), '');
      expect(normalizeDialablePhoneNumber('1234567890123456'), '');
    });
  });

  group('isWithinTrackedHours', () {
    test('respects punchInAt and punchOutAt bounds', () {
      final punchIn = DateTime.utc(2026, 5, 1, 4, 0, 0);
      final punchOut = DateTime.utc(2026, 5, 1, 13, 0, 0);

      expect(
        CallSyncModule.instance.isWithinTrackedHours(
          DateTime.utc(2026, 5, 1, 3, 59, 0),
          punchInAt: punchIn,
          punchOutAt: punchOut,
        ),
        isFalse,
      );
      expect(
        CallSyncModule.instance.isWithinTrackedHours(
          DateTime.utc(2026, 5, 1, 8, 30, 0),
          punchInAt: punchIn,
          punchOutAt: punchOut,
        ),
        isTrue,
      );
      expect(
        CallSyncModule.instance.isWithinTrackedHours(
          DateTime.utc(2026, 5, 1, 13, 1, 0),
          punchInAt: punchIn,
          punchOutAt: punchOut,
        ),
        isFalse,
      );
    });
  });
}
