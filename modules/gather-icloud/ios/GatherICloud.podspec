Pod::Spec.new do |s|
  s.name           = 'GatherICloud'
  s.version        = '1.0.0'
  s.summary        = 'iCloud container file access for Gather backups'
  s.description    = 'Lists, copies, and removes files in the Gather iCloud container.'
  s.license        = 'UNLICENSED'
  s.author         = 'Spencer Chang'
  s.homepage       = 'https://github.com/spencerc99/gather'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.4'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  s.source_files = '**/*.swift'
end
