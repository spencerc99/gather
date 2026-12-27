// ABOUTME: Exposes the app's private iCloud container to JavaScript as plain file operations.
// ABOUTME: Lists, copies in, copies out, and deletes files without loading their contents into memory.
import ExpoModulesCore

// Expo runs every module's async functions on one shared serial queue. Waiting
// for an iCloud download there would stall unrelated modules, so transfers get
// their own queue.
private let transferQueue = DispatchQueue(
  label: "gather.icloud.transfer",
  qos: .userInitiated,
  attributes: .concurrent
)

public final class GatherICloudModule: Module {
  public func definition() -> ModuleDefinition {
    Name("GatherICloud")

    AsyncFunction("isAvailableAsync") { () -> Bool in
      return FileManager.default.ubiquityIdentityToken != nil && containerURL() != nil
    }.runOnQueue(transferQueue)

    AsyncFunction("listCloudFilesAsync") { (directory: String, promise: Promise) in
      guard let container = containerURL() else {
        promise.reject(ICloudUnavailableException())
        return
      }
      let root = container.appendingPathComponent(directory, isDirectory: true)
      DispatchQueue.main.async {
        MetadataListing(root: root).start { result in
          transferQueue.async {
            switch result {
            case .success(let files):
              promise.resolve(mergeLocalFiles(into: files, root: root))
            case .failure(let error):
              promise.reject(error)
            }
          }
        }
      }
    }.runOnQueue(transferQueue)

    AsyncFunction("listLocalFilesAsync") { (directory: URL) -> [[String: Any]] in
      return localFiles(in: directory).map { ["path": $0.path, "size": $0.size] }
    }.runOnQueue(transferQueue)

    AsyncFunction("uploadAsync") { (localDirectory: URL, localPath: String, cloudPath: String) in
      let container = try requireContainer()
      let source = localDirectory.appendingPathComponent(localPath)
      let destination = container.appendingPathComponent(cloudPath)
      try FileManager.default.createDirectory(
        at: destination.deletingLastPathComponent(),
        withIntermediateDirectories: true
      )
      try coordinateWriting(at: destination, options: .forReplacing) { url in
        try replaceFile(at: url, withCopyOf: source)
      }
    }.runOnQueue(transferQueue)

    AsyncFunction("downloadAsync") { (cloudPath: String, localDirectory: URL, localPath: String, timeoutSeconds: Double) in
      let container = try requireContainer()
      let source = container.appendingPathComponent(cloudPath)
      let destination = localDirectory.appendingPathComponent(localPath)
      try waitUntilDownloaded(source, timeout: timeoutSeconds)
      try FileManager.default.createDirectory(
        at: destination.deletingLastPathComponent(),
        withIntermediateDirectories: true
      )
      try coordinateReading(at: source) { url in
        try replaceFile(at: destination, withCopyOf: url)
      }
    }.runOnQueue(transferQueue)

    AsyncFunction("deleteAsync") { (cloudPath: String) in
      let container = try requireContainer()
      let target = container.appendingPathComponent(cloudPath)
      try coordinateWriting(at: target, options: .forDeleting) { url in
        do {
          try FileManager.default.removeItem(at: url)
        } catch CocoaError.fileNoSuchFile {
          // Already gone, possibly deleted by another device.
        }
      }
    }.runOnQueue(transferQueue)
  }
}

// MARK: - Container

private func containerURL() -> URL? {
  return FileManager.default.url(forUbiquityContainerIdentifier: nil)
}

private func requireContainer() throws -> URL {
  guard let container = containerURL() else {
    throw ICloudUnavailableException()
  }
  return container
}

// MARK: - File helpers

private struct LocalFile {
  let path: String
  let size: Int
}

private func normalizedPath(_ url: URL) -> String {
  let path = url.standardizedFileURL.path
  return path.hasPrefix("/private/") ? String(path.dropFirst("/private".count)) : path
}

private func relativePath(of url: URL, under root: URL) -> String? {
  let prefix = normalizedPath(root) + "/"
  let path = normalizedPath(url)
  return path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : nil
}

private func localFiles(in directory: URL) -> [LocalFile] {
  let keys: [URLResourceKey] = [.isRegularFileKey, .fileSizeKey]
  guard let enumerator = FileManager.default.enumerator(
    at: directory,
    includingPropertiesForKeys: keys,
    // Skips .DS_Store and the ".name.icloud" placeholders of undownloaded files.
    options: [.skipsHiddenFiles]
  ) else {
    return []
  }
  var files: [LocalFile] = []
  for case let url as URL in enumerator {
    guard let values = try? url.resourceValues(forKeys: Set(keys)),
      values.isRegularFile == true,
      let path = relativePath(of: url, under: directory) else {
      continue
    }
    files.append(LocalFile(path: path, size: values.fileSize ?? -1))
  }
  return files
}

/// Files copied in moments ago can be missing from the metadata index, so add
/// whatever is already on disk in the container.
private func mergeLocalFiles(into cloudFiles: [String: [String: Any]], root: URL) -> [[String: Any]] {
  var merged = cloudFiles
  for file in localFiles(in: root) where merged[file.path] == nil {
    merged[file.path] = ["path": file.path, "size": file.size, "isUploaded": false]
  }
  return Array(merged.values)
}

/// Stages the copy in a temporary file first, so an interrupted copy
/// never leaves a truncated file at the destination.
private func replaceFile(at destination: URL, withCopyOf source: URL) throws {
  let fileManager = FileManager.default
  let staged = fileManager.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  try fileManager.copyItem(at: source, to: staged)
  defer { try? fileManager.removeItem(at: staged) }
  if fileManager.fileExists(atPath: destination.path) {
    _ = try fileManager.replaceItemAt(destination, withItemAt: staged)
  } else {
    try fileManager.moveItem(at: staged, to: destination)
  }
}

private func waitUntilDownloaded(_ url: URL, timeout: TimeInterval) throws {
  if isDownloaded(url) {
    return
  }
  try FileManager.default.startDownloadingUbiquitousItem(at: url)
  let deadline = Date().addingTimeInterval(timeout)
  while !isDownloaded(url) {
    if let error = downloadError(url) {
      throw error
    }
    if Date() > deadline {
      throw ICloudDownloadTimeoutException(url.lastPathComponent)
    }
    Thread.sleep(forTimeInterval: 0.2)
  }
}

private func isDownloaded(_ url: URL) -> Bool {
  var url = url
  url.removeAllCachedResourceValues()
  let values = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
  guard let status = values?.ubiquitousItemDownloadingStatus else {
    // Files that iCloud has not picked up yet have no status but are on disk.
    return FileManager.default.fileExists(atPath: url.path)
  }
  return status == .current
}

private func downloadError(_ url: URL) -> Error? {
  var url = url
  url.removeAllCachedResourceValues()
  let values = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingErrorKey])
  return values?.ubiquitousItemDownloadingError
}

private func coordinateWriting(
  at url: URL,
  options: NSFileCoordinator.WritingOptions,
  _ body: (URL) throws -> Void
) throws {
  var coordinationError: NSError?
  var bodyError: Error?
  NSFileCoordinator().coordinate(writingItemAt: url, options: options, error: &coordinationError) { coordinated in
    do {
      try body(coordinated)
    } catch {
      bodyError = error
    }
  }
  if let error = coordinationError ?? bodyError {
    throw error
  }
}

private func coordinateReading(at url: URL, _ body: (URL) throws -> Void) throws {
  var coordinationError: NSError?
  var bodyError: Error?
  NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &coordinationError) { coordinated in
    do {
      try body(coordinated)
    } catch {
      bodyError = error
    }
  }
  if let error = coordinationError ?? bodyError {
    throw error
  }
}

// MARK: - Metadata listing

/// Lists container files through Spotlight metadata, which also covers files
/// that exist in iCloud but have not been downloaded to this device.
private final class MetadataListing {
  typealias Files = [String: [String: Any]]

  private static let timeout: TimeInterval = 30
  private let root: URL
  private let query = NSMetadataQuery()
  private var observer: NSObjectProtocol?
  private var completion: ((Result<Files, Error>) -> Void)?

  init(root: URL) {
    self.root = root
  }

  /// Must be called on the main thread, which delivers the query's notifications.
  /// The observer keeps this object alive until the query finishes or times out.
  func start(completion: @escaping (Result<Files, Error>) -> Void) {
    self.completion = completion
    query.searchScopes = [NSMetadataQueryUbiquitousDataScope]
    query.predicate = NSPredicate(format: "%K LIKE '*'", NSMetadataItemFSNameKey)
    observer = NotificationCenter.default.addObserver(
      forName: .NSMetadataQueryDidFinishGathering,
      object: query,
      queue: .main
    ) { _ in
      self.query.disableUpdates()
      self.finish(.success(self.collectFiles()))
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.timeout) { [weak self] in
      self?.finish(.failure(ICloudListingException()))
    }
    if !query.start() {
      finish(.failure(ICloudListingException()))
    }
  }

  private func finish(_ result: Result<Files, Error>) {
    guard let completion = completion else {
      return
    }
    self.completion = nil
    query.stop()
    if let observer = observer {
      NotificationCenter.default.removeObserver(observer)
    }
    observer = nil
    completion(result)
  }

  private func collectFiles() -> Files {
    var files: Files = [:]
    for case let item as NSMetadataItem in query.results {
      guard let url = item.value(forAttribute: NSMetadataItemURLKey) as? URL,
        let path = relativePath(of: url, under: root),
        item.value(forAttribute: NSMetadataItemContentTypeKey) as? String != "public.folder" else {
        continue
      }
      files[path] = [
        "path": path,
        "size": (item.value(forAttribute: NSMetadataItemFSSizeKey) as? NSNumber)?.intValue ?? -1,
        "isUploaded": (item.value(forAttribute: NSMetadataUbiquitousItemIsUploadedKey) as? NSNumber)?.boolValue ?? false
      ]
    }
    return files
  }
}

// MARK: - Exceptions

internal final class ICloudUnavailableException: Exception {
  override var reason: String {
    "iCloud Drive is not available. Check that you are signed in to iCloud and that iCloud Drive is on for Gather."
  }
}

internal final class ICloudListingException: Exception {
  override var reason: String {
    "iCloud did not return the list of backup files"
  }
}

internal final class ICloudDownloadTimeoutException: GenericException<String> {
  override var reason: String {
    "Timed out downloading \(param) from iCloud"
  }
}
