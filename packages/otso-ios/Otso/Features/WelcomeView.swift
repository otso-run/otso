import SwiftUI

/// The first screen, before either half is set up: the Vault and Publish work on their own,
/// so the person picks whichever they want first and adds the other later.
struct WelcomeView: View {
    var body: some View {
        ScrollView {
            VStack(spacing: 28) {
                VStack(spacing: 14) {
                    Image("Logo")
                        .resizable()
                        .frame(width: 88, height: 88)
                        .clipShape(.rect(cornerRadius: 20))
                        .accessibilityHidden(true)
                    Text("Welcome to Otso")
                        .font(.largeTitle.bold())
                        .multilineTextAlignment(.center)
                    Text("Look back through everything you’ve saved, and publish to your own website. Start with either one.")
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .padding(.top, 40)

                VStack(spacing: 12) {
                    NavigationLink { PairView() } label: {
                        WayIn(symbol: "archivebox",
                              title: "Search your Vault",
                              detail: "Pair with otso on your Mac to search everything you’ve saved, see this day in earlier years, and capture notes, photos and voice.",
                              action: "Pair with otso")
                    }
                    .accessibilityIdentifier("welcome.vault")

                    NavigationLink {
                        SignInView().navigationTitle("Publish").navigationBarTitleDisplayMode(.inline)
                    } label: {
                        WayIn(symbol: "pencil.tip",
                              title: "Publish to your site",
                              detail: "Sign in with IndieAuth to write notes, articles and photos on your own domain. Drafts can back up to GitHub.",
                              action: "Sign in to your site")
                    }
                    .accessibilityIdentifier("welcome.publish")
                }
                .buttonStyle(.plain)

                Text("You can add the other one any time from its tab or from Settings.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
            .frame(maxWidth: 520)
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color(uiColor: .systemGroupedBackground))
        .toolbar(.hidden, for: .navigationBar)
    }
}

/// One of the two ways in, as a card.
private struct WayIn: View {
    let symbol: String
    let title: String
    let detail: String
    let action: String

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: symbol)
                .font(.title2)
                .foregroundStyle(.tint)
                .frame(width: 48, height: 48)
                .background(.tint.opacity(0.12), in: .rect(cornerRadius: 12))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.headline)
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Label(action, systemImage: "chevron.right")
                    .labelStyle(TrailingIcon())
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.tint)
                    .padding(.top, 2)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemGroupedBackground), in: .rect(cornerRadius: 20))
        .contentShape(.rect(cornerRadius: 20))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }
}

private struct TrailingIcon: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.title; configuration.icon.imageScale(.small) }
    }
}
