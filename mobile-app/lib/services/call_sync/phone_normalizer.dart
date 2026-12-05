/// Normalizes phone numbers by stripping spaces, dashes, parentheses,
/// leading +91 / 91 (for Indian 12-digit numbers), and leading 0s.
String normalizePhoneNumber(String? raw) {
  if (raw == null || raw.isEmpty) return '';
  var digits = raw.replaceAll(RegExp(r'[^\d]'), '');
  if (digits.isEmpty) return '';
  if (digits.startsWith('00')) {
    digits = digits.substring(2);
  }
  if (digits.length == 12 && digits.startsWith('91')) {
    digits = digits.substring(2);
  }
  if (digits.length == 11 && digits.startsWith('0')) {
    digits = digits.substring(1);
  }
  if (digits.length > 10) {
    digits = digits.substring(digits.length - 10);
  }
  return digits;
}

/// Removes common display formatting while preserving an international prefix.
/// Returns an empty string when the input is not a dialable phone number.
String normalizeDialablePhoneNumber(String? raw) {
  if (raw == null) return '';
  final value = raw.trim();
  if (value.isEmpty || !RegExp(r'^[+0-9()\s.-]+$').hasMatch(value)) return '';

  final hasInternationalPrefix = value.startsWith('+');
  var digits = value.replaceAll(RegExp(r'\D'), '');
  if (digits.startsWith('00')) {
    digits = digits.substring(2);
  } else if (!hasInternationalPrefix &&
      digits.length == 11 &&
      digits.startsWith('0')) {
    digits = digits.substring(1);
  }

  if (digits.length < 7 || digits.length > 15) return '';
  if (hasInternationalPrefix || (!value.startsWith('+') && digits.length == 12 && digits.startsWith('91'))) {
    return '+$digits';
  }
  return digits;
}
