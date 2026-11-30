import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:eazzio_telecaller/services/api_service.dart';
import 'package:eazzio_telecaller/screens/login_screen.dart';
import 'package:eazzio_telecaller/screens/dashboard_screen.dart';
import 'package:eazzio_telecaller/screens/company_admin_dashboard_screen.dart';

class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> {
  @override
  void initState() {
    super.initState();
    _checkSession();
  }

  Future<void> _checkSession() async {
    final prefs = await SharedPreferences.getInstance();
    final bool explicitLogout = prefs.getBool('explicit_logout') ?? true;
    final int? bgAtMs = prefs.getInt('backgrounded_at_ms');
    final int nowMs = DateTime.now().millisecondsSinceEpoch;
    final bool timedOutInBackground = bgAtMs != null && (nowMs - bgAtMs) >= 5 * 60 * 1000;

    if (ApiService.isAuthenticated && !explicitLogout && !timedOutInBackground) {
      await prefs.remove('backgrounded_at_ms');
      final role = prefs.getString('user_role') ?? 'telecaller';
      if (mounted) {
        Navigator.pushReplacement(
          context,
          PageRouteBuilder(
            pageBuilder: (context, animation, secondaryAnimation) =>
                (role == 'admin' || role == 'superadmin')
                    ? const CompanyAdminDashboardScreen()
                    : const DashboardScreen(),
            transitionDuration: Duration.zero,
            reverseTransitionDuration: Duration.zero,
          ),
        );
      }
      return;
    }

    await ApiService.clearSessionOnly();
    if (mounted) {
      Navigator.pushReplacement(
        context,
        PageRouteBuilder(
          pageBuilder: (context, animation, secondaryAnimation) => const LoginScreen(),
          transitionDuration: Duration.zero,
          reverseTransitionDuration: Duration.zero,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final bgColor = isDark ? const Color(0xFF0A0B10) : Colors.white;

    return Scaffold(
      backgroundColor: bgColor,
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(32.0),
          child: Image.asset(
            'assets/logo_light.png',
            width: 360.0,
            fit: BoxFit.contain,
          ),
        ),
      ),
    );
  }
}
