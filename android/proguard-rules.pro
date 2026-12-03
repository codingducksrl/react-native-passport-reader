# Bouncy Castle's provider instantiates its algorithms by class name.
-keep class org.bouncycastle.** { *; }
# Only its LDAP certificate store uses these, which Android lacks.
-dontwarn javax.naming.**
# OpenCV's native code throws this class by name.
-keep class org.opencv.core.CvException { <init>(java.lang.String); }
