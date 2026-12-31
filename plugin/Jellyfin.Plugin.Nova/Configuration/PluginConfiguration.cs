using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.Nova.Configuration;

/// <summary>
/// Configuration options for Jellyfin Nova.
/// </summary>
public class PluginConfiguration : BasePluginConfiguration
{
    /// <summary>
    /// Gets or sets a value indicating whether Jellyfin Nova UI injection is enabled.
    /// </summary>
    public bool Enabled { get; set; } = true;

    /// <summary>
    /// Gets or sets the active full UI theme: nova or nothing.
    /// </summary>
    public string ActiveTheme { get; set; } = "nova";

    /// <summary>
    /// Gets or sets a value indicating whether the Home Spotlight Hero &amp; Top 10 banner is enabled.
    /// </summary>
    public bool EnableSpotlight { get; set; } = true;

    /// <summary>
    /// Gets or sets a value indicating whether dark theme should be enforced for all web clients.
    /// </summary>
    public bool ForceDarkTheme { get; set; } = true;

    /// <summary>
    /// Gets or sets the theme accent color in #RRGGBB hex format.
    /// </summary>
    public string AccentColor { get; set; } = "#00d26a";

    /// <summary>
    /// Gets or sets a value indicating whether the Top 10 row in the Home Spotlight is enabled.
    /// </summary>
    public bool EnableTop10Row { get; set; } = true;

    /// <summary>
    /// Gets or sets the Top 10 layout style for the Nothing theme: carousel or interactive.
    /// </summary>
    public string NothingTop10Style { get; set; } = "carousel";

    /// <summary>
    /// Gets or sets the movie/show details page layout style for the Nothing theme: editorial or poster.
    /// </summary>
    public string NothingDetailsStyle { get; set; } = "editorial";

    /// <summary>
    /// Gets or sets a value indicating whether hover trailer previews on cards are enabled.
    /// </summary>
    public bool EnableHoverTrailers { get; set; } = true;

    /// <summary>
    /// Gets or sets a value indicating whether the Library Hero Banner is enabled.
    /// </summary>
    public bool EnableLibraryBanner { get; set; } = true;

    /// <summary>
    /// Gets or sets a value indicating whether the custom Nova Video Player OSD bar is enabled.
    /// </summary>
    public bool EnableCustomVideoOsd { get; set; } = true;

    /// <summary>
    /// Gets or sets a value indicating whether background Hero Theme Video playback is enabled on details pages.
    /// </summary>
    public bool EnableHeroThemeVideo { get; set; } = true;

    /// <summary>
    /// Gets or sets the Spotlight content source: latest, random, toprated, or collection.
    /// </summary>
    public string SpotlightSource { get; set; } = "latest";

    /// <summary>
    /// Gets or sets the selected Collection/Playlist Id when <see cref="SpotlightSource"/> is collection.
    /// </summary>
    public string SpotlightCollectionId { get; set; } = string.Empty;

    /// <summary>
    /// Gets or sets the performance / lite mode: off, auto, or on.
    /// Defaults to "auto" so Smart TVs and low-power devices automatically run smoothly while desktop/modern devices get the full experience.
    /// </summary>
    public string PerformanceMode { get; set; } = "auto";

    /// <summary>
    /// Gets or sets a value indicating whether the server-side cached OMDb/TMDB metadata proxy is enabled.
    /// </summary>
    public bool EnableExternalMetadataProxy { get; set; } = true;

    /// <summary>
    /// Gets or sets an optional OMDb API key (kept server-side only; never exposed to web clients).
    /// </summary>
    public string OmdbApiKey { get; set; } = string.Empty;

    /// <summary>
    /// Gets or sets an optional TMDB API key (kept server-side only; never exposed to web clients).
    /// </summary>
    public string TmdbApiKey { get; set; } = string.Empty;
}
