import AppKit
import SwiftUI

private struct Project: Decodable, Identifiable {
    enum Health: String, Decodable {
        case healthy, unhealthy, offline

        var color: Color {
            switch self {
            case .healthy: .green
            case .unhealthy: .orange
            case .offline: .red
            }
        }
    }

    struct Check: Decodable {
        let state: Health
    }

    struct NamedURL: Decodable {
        let url: URL
    }

    let id: String
    let name: String
    let sectionId: String?
    let tailnetUrl: URL?
    let localUrl: URL?
    let otherUrl: URL?
    let extraUrls: [NamedURL]?
    let faviconPath: String?
    let health: Check

    var destination: URL? { tailnetUrl ?? localUrl ?? otherUrl ?? extraUrls?.first?.url }
}

private struct DirectoryResponse: Decodable {
    struct Section: Decodable {
        let id: String
        let name: String
    }

    let projects: [Project]
    let sections: [Section]?
}

private struct ProjectGroup: Identifiable {
    let id: String
    let name: String?
    let projects: [Project]
}

@MainActor
private final class Directory: ObservableObject {
    @Published private var snapshot = DirectoryResponse(projects: [], sections: nil)
    @Published private(set) var unavailable = false
    private var loading = false
    @Published private(set) var checked = false
    let dashboard: URL

    var projects: [Project] { snapshot.projects }

    var groups: [ProjectGroup] {
        let sections = snapshot.sections ?? []
        guard !sections.isEmpty else {
            return [ProjectGroup(id: "all", name: nil, projects: projects)]
        }
        let members = Dictionary(grouping: projects, by: \.sectionId)
        var groups = sections.compactMap { section in
            members[section.id].map { ProjectGroup(id: section.id, name: section.name, projects: $0) }
        }
        if let unsectioned = members[nil] {
            groups.append(ProjectGroup(id: "unsectioned", name: "Unsectioned", projects: unsectioned))
        }
        return groups
    }

    init() {
        let preference = UserDefaults.standard.integer(forKey: "DashboardPort")
        let bundled = Bundle.main.object(forInfoDictionaryKey: "CodashPort") as? String
        let port = (1024...65535).contains(preference) ? preference : (bundled.flatMap(Int.init) ?? 4360)
        dashboard = URL(string: "http://127.0.0.1:\(port)")!
    }

    func refresh() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let request = URLRequest(url: dashboard.appendingPathComponent("api/projects"), timeoutInterval: 25)
            let (data, response) = try await URLSession.shared.data(for: request)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                throw URLError(.badServerResponse)
            }
            snapshot = try JSONDecoder().decode(DirectoryResponse.self, from: data)
            unavailable = false
            checked = true
        } catch {
            if !Task.isCancelled {
                unavailable = true
                checked = true
            }
        }
    }
}

private struct ProjectRow: View {
    static let height: CGFloat = 30
    let project: Project
    let stale: Bool
    let faviconURL: URL?
    @State private var favicon: NSImage?
    @State private var hovered = false

    private var health: String { stale ? "Status unknown" : project.health.state.rawValue.capitalized }

    var body: some View {
        Group {
            if let destination = project.destination {
                Link(destination: destination) { label }
                    .buttonStyle(.plain)
            } else {
                label
            }
        }
        .accessibilityLabel("\(project.name), \(health)")
        .onHover { hovered = $0 }
        .task(id: faviconURL) {
            favicon = nil
            guard let faviconURL,
                  let (data, response) = try? await URLSession.shared.data(from: faviconURL),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  !Task.isCancelled else { return }
            favicon = NSImage(data: data)
        }
    }

    private var label: some View {
        HStack(spacing: 7) {
            Circle()
                .fill(stale ? Color.secondary : project.health.state.color)
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
            Group {
                if let favicon {
                    Image(nsImage: favicon)
                        .resizable()
                        .scaledToFit()
                } else {
                    Text(project.name.prefix(1).uppercased())
                        .font(.system(size: 11, weight: .semibold))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
                }
            }
            .frame(width: 18, height: 18)
            .accessibilityHidden(true)
            Text(project.name).lineLimit(1)
            Spacer(minLength: 4)
            if stale || project.health.state != .healthy {
                Text(health)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity, minHeight: Self.height, alignment: .leading)
        .background(hovered && project.destination != nil ? Color.primary.opacity(0.08) : .clear, in: RoundedRectangle(cornerRadius: 5))
        .contentShape(Rectangle())
    }
}

private struct MenuPanel: View {
    @ObservedObject var directory: Directory

    private var summary: String? {
        if directory.unavailable { return "Codash service unavailable" }
        if !directory.checked { return "Checking connections…" }
        if directory.projects.isEmpty { return "No projects yet" }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let summary {
                Text(summary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if !directory.projects.isEmpty {
                let groups = directory.groups
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(groups) { group in
                            if let name = group.name {
                                HStack(spacing: 6) {
                                    if name.lowercased() == "cosuite",
                                       let resource = Bundle.main.url(forResource: "cosuite", withExtension: "svg"),
                                       let icon = NSImage(contentsOf: resource) {
                                        Image(nsImage: icon)
                                            .resizable()
                                            .scaledToFit()
                                            .frame(width: 16, height: 16)
                                            .accessibilityHidden(true)
                                    }
                                    Text(name)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                        .accessibilityAddTraits(.isHeader)
                                }
                                .frame(height: 24)
                            }
                            ForEach(group.projects) { project in
                                ProjectRow(
                                    project: project,
                                    stale: directory.unavailable,
                                    faviconURL: project.faviconPath.flatMap { URL(string: $0, relativeTo: directory.dashboard)?.absoluteURL }
                                )
                            }
                        }
                    }
                }
                .frame(height: min(ProjectRow.height * CGFloat(directory.projects.count) + 24 * CGFloat(groups.filter { $0.name != nil }.count), 264))
            }
            Divider()
            HStack {
                Link("Open Dashboard", destination: directory.dashboard)
                    .fontWeight(.medium)
                Spacer()
                Button("Quit") { NSApplication.shared.terminate(nil) }
                    .buttonStyle(.borderless)
            }
        }
        .padding(10)
        .frame(width: 280)
        .task {
            while !Task.isCancelled {
                await directory.refresh()
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }
}

@main
struct Codash: App {
    @StateObject private var directory = Directory()

    var body: some Scene {
        MenuBarExtra("Codash", systemImage: "speedometer") {
            MenuPanel(directory: directory)
        }
        .menuBarExtraStyle(.window)
    }
}
