require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'PassportReader'
  s.version        = package['version']
  s.summary        = package['description']
  s.license        = package['license']
  s.author         = package['author']
  s.homepage       = package['homepage']
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/codingducksrl/react-native-passport-reader.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'OpenSSL-Universal', '3.6.2000'
  s.source_files = '**/*.swift'
  s.exclude_files = 'Package.swift', 'Tests/**/*'
end
