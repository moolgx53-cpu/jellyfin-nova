using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Jellyfin.Plugin.Nova.Configuration;
using MediaBrowser.Controller.Net;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.Nova;

/// <summary>
/// Serves Jellyfin Nova's embedded web assets and injects Nova into Jellyfin's index.html in memory
/// without modifying any files on disk.
/// </summary>
public class NovaWebMiddleware
{
    private const string ResourcePrefix = "Jellyfin.Plugin.Nova.Assets.";

    private static readonly string[] AssetPrefixes = { "/web/ui/", "/web/nova/", "/NovaUI/" };

    private static readonly Dictionary<string, string> AssetContentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        ["abyss.css"] = "text/css; charset=utf-8",
        ["library-banner.css"] = "text/css; charset=utf-8",
        ["library-banner.js"] = "application/javascript; charset=utf-8",
        ["movie-details.css"] = "text/css; charset=utf-8",
        ["movie-details.js"] = "application/javascript; charset=utf-8",
        ["abyss-state.js"] = "application/javascript; charset=utf-8",
        ["nova-boot.js"] = "application/javascript; charset=utf-8",
        ["spotlight.html"] = "text/html; charset=utf-8",
        ["spotlight.css"] = "text/css; charset=utf-8",
        ["spotlight.js"] = "application/javascript; charset=utf-8",
        ["nothing.css"] = "text/css; charset=utf-8",
        ["nothing.js"] = "application/javascript; charset=utf-8",
        ["doto-latin.woff2"] = "font/woff2",
        ["doto-latin-ext.woff2"] = "font/woff2",
        ["material-icons-round.woff2"] = "font/woff2"
    };

    private sealed record AssetEntry(byte[] Raw, byte[] Gzip, byte[] Brotli, string ETagBase);

    private sealed record CachedVersionEntry(string Key, byte[] Payload);

    private sealed record CachedIndexEntry(string Key, AssetEntry Entry);

    private sealed record ProxyCacheEntry(byte[] Payload, DateTimeOffset ExpiresAt);

    private static readonly ConcurrentDictionary<string, AssetEntry> CachedAssets = new(StringComparer.OrdinalIgnoreCase);

    private static readonly ConcurrentDictionary<string, ProxyCacheEntry> ProxyCache = new(StringComparer.OrdinalIgnoreCase);

    private static readonly HttpClient MetadataHttpClient = new()
    {
        Timeout = TimeSpan.FromSeconds(3)
    };

    private static readonly Regex ImdbIdRegex = new(@"^tt\d{5,10}$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex NumericIdRegex = new(@"^\d{1,10}$", RegexOptions.Compiled);
    private static readonly Regex YearRegex = new(@"^\d{4}$", RegexOptions.Compiled);

    private static volatile CachedVersionEntry? _cachedVersion;

    private static volatile CachedIndexEntry? _cachedIndex;

    private static readonly Regex LegacyAssetTagRegex = new(
        @"<(?:link[^>]+href=[""'](?:/?web/)?ui/(?:abyss|library-banner|movie-details|spotlight)\.css[^""']*[""'][^>]*>|script[^>]+src=[""'](?:/?web/)?ui/(?:library-banner|movie-details|abyss-state|nova-boot|spotlight)\.js[^""']*[""'][^>]*>\s*</script>)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex SpotlightCssHrefRegex = new(
        @"spotlight\.css(?:\?v=[^""']*)?",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex HexColorRegex = new(
        @"^#[0-9a-fA-F]{6}$",
        RegexOptions.Compiled);

    private const string HeadPreloadSnippet = """
    <script>
        try {
            var isJmp = !!(window.jmpInfo || (navigator.userAgent && /JellyfinMediaPlayer/i.test(navigator.userAgent)) || (window.api && window.api.player));
            if (isJmp) {
                document.documentElement.classList.add('is-jmp-app');
            } else {
                document.documentElement.classList.add('is-web-browser');
            }
        } catch(e){}
    </script>
    <style>
        html.nova-theme-nova:not(.is-jmp-app),
        html.nova-theme-nova:not(.is-jmp-app) body,
        html.nova-theme-nothing:not(.is-jmp-app),
        html.nova-theme-nothing:not(.is-jmp-app) body {
            background-color: #000000 !important;
        }
        .is-jmp-app .backgroundContainer-transparent:not(.withBackdrop),
        .is-jmp-app.transparentDocument {
            background: 0 0 !important;
            background-color: transparent !important;
        }
    </style>
""";

    private readonly RequestDelegate _next;
    private readonly ILogger<NovaWebMiddleware> _logger;

    /// <summary>
    /// Initializes a new instance of the <see cref="NovaWebMiddleware"/> class.
    /// </summary>
    /// <param name="next">The next middleware in the pipeline.</param>
    /// <param name="logger">Logger instance.</param>
    public NovaWebMiddleware(RequestDelegate next, ILogger<NovaWebMiddleware> logger)
    {
        _next = next;
        _logger = logger;
    }

    /// <summary>
    /// Processes incoming HTTP requests.
    /// </summary>
    /// <param name="context">Current HTTP context.</param>
    /// <returns>A task representing the asynchronous operation.</returns>
    public Task InvokeAsync(HttpContext context)
    {
        var plugin = Plugin.Instance;
        var config = plugin?.Configuration;
        if (plugin is null || config is null)
        {
            return _next(context);
        }

        var path = context.Request.Path.Value;
        if (string.IsNullOrEmpty(path))
        {
            return _next(context);
        }

        // Fix Jellyfin 10.11 false-positive IsAnamorphic remuxing (which causes fMP4-HLS drift/stutter/early-end)
        if (config.Enabled
            && HttpMethods.IsPost(context.Request.Method)
            && path.EndsWith("/PlaybackInfo", StringComparison.OrdinalIgnoreCase))
        {
            return HandlePlaybackInfoDirectPlayFixAsync(context);
        }

        if (path.IndexOf("/web", StringComparison.OrdinalIgnoreCase) < 0
            && path.IndexOf("/NovaUI", StringComparison.OrdinalIgnoreCase) < 0)
        {
            return _next(context);
        }

        var assetVersion = plugin.AssetVersion;
        var method = context.Request.Method;
        var isGetOrHead = HttpMethods.IsGet(method) || HttpMethods.IsHead(method);

        // Always allow version.json so open tabs detect live enable/disable & plugin upgrades immediately
        if (isGetOrHead
            && TryExtractAssetFileName(path, out var probeFileName)
            && probeFileName.Equals("version.json", StringComparison.OrdinalIgnoreCase))
        {
            return ServeEmbeddedAssetAsync(context, assetVersion, config, probeFileName, method);
        }

        if (!config.Enabled)
        {
            return _next(context);
        }

        // 0. Server-side cached OMDb/TMDB metadata proxy under /NovaUI/api/{endpoint} or /web/nova/api/{endpoint}
        if (HttpMethods.IsGet(method) && TryExtractProxyEndpoint(path, out var proxyEndpoint))
        {
            return HandleMetadataProxyAsync(context, config, proxyEndpoint);
        }

        // 1. Serve embedded Nova assets under /web/ui/{file}, /web/nova/{file}, or /NovaUI/{file}
        if (isGetOrHead && TryExtractAssetFileName(path, out var fileName))
        {
            return ServeEmbeddedAssetAsync(context, assetVersion, config, fileName, method);
        }

        // 2. Intercept Jellyfin Web index.html and inject Nova scripts & styles in memory
        if (HttpMethods.IsGet(method) && IsWebIndexRequest(path))
        {
            return HandleIndexHtmlInjectionAsync(context, assetVersion, config);
        }

        return _next(context);
    }

    private static bool TryGetPropertyIgnoreCase(JsonObject obj, string name, out JsonNode? value)
    {
        if (obj.TryGetPropertyValue(name, out value))
        {
            return true;
        }

        foreach (var kv in obj)
        {
            if (string.Equals(kv.Key, name, StringComparison.OrdinalIgnoreCase))
            {
                value = kv.Value;
                return true;
            }
        }

        value = null;
        return false;
    }

    private static string? GetStringPropertyIgnoreCase(JsonObject obj, string name)
    {
        return TryGetPropertyIgnoreCase(obj, name, out var node)
            && node is JsonValue jv
            && jv.TryGetValue<string>(out var s)
            ? s
            : null;
    }

    private static bool MatchesModernBrowserCodec(string? codecSpec)
    {
        if (string.IsNullOrWhiteSpace(codecSpec))
        {
            return true;
        }

        var parts = codecSpec.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        foreach (var part in parts)
        {
            if (part.Equals("h264", StringComparison.OrdinalIgnoreCase)
                || part.Equals("hevc", StringComparison.OrdinalIgnoreCase)
                || part.Equals("av1", StringComparison.OrdinalIgnoreCase)
                || part.Equals("vp9", StringComparison.OrdinalIgnoreCase)
                || part.Equals("vp8", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private async Task HandlePlaybackInfoDirectPlayFixAsync(HttpContext context)
    {
        var contentType = context.Request.ContentType ?? string.Empty;
        if (contentType.IndexOf("json", StringComparison.OrdinalIgnoreCase) < 0
            || (context.Request.ContentLength is long len && len > 524288))
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        try
        {
            context.Request.EnableBuffering();
            string bodyText;
            using (var reader = new StreamReader(context.Request.Body, Encoding.UTF8, detectEncodingFromByteOrderMarks: false, bufferSize: 4096, leaveOpen: true))
            {
                bodyText = await reader.ReadToEndAsync(context.RequestAborted).ConfigureAwait(false);
            }

            if (string.IsNullOrEmpty(bodyText)
                || bodyText.IndexOf("IsAnamorphic", StringComparison.OrdinalIgnoreCase) < 0)
            {
                context.Request.Body.Position = 0;
                await _next(context).ConfigureAwait(false);
                return;
            }

            if (JsonNode.Parse(bodyText) is JsonObject root
                && TryGetPropertyIgnoreCase(root, "DeviceProfile", out var profileNode)
                && profileNode is JsonObject deviceProfile
                && TryGetPropertyIgnoreCase(deviceProfile, "CodecProfiles", out var codecProfilesNode)
                && codecProfilesNode is JsonArray codecProfiles)
            {
                var removedCount = 0;
                foreach (var cpNode in codecProfiles)
                {
                    if (cpNode is not JsonObject cp)
                    {
                        continue;
                    }

                    var cpType = GetStringPropertyIgnoreCase(cp, "Type");
                    if (!string.Equals(cpType, "Video", StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }

                    var cpCodec = GetStringPropertyIgnoreCase(cp, "Codec");
                    if (!MatchesModernBrowserCodec(cpCodec))
                    {
                        continue;
                    }

                    if (!TryGetPropertyIgnoreCase(cp, "Conditions", out var condsNode) || condsNode is not JsonArray conds)
                    {
                        continue;
                    }

                    for (var i = conds.Count - 1; i >= 0; i--)
                    {
                        if (conds[i] is not JsonObject cond)
                        {
                            continue;
                        }

                        var prop = GetStringPropertyIgnoreCase(cond, "Property");
                        var op = GetStringPropertyIgnoreCase(cond, "Condition");
                        var val = GetStringPropertyIgnoreCase(cond, "Value");
                        if (string.Equals(prop, "IsAnamorphic", StringComparison.OrdinalIgnoreCase)
                            && string.Equals(op, "NotEquals", StringComparison.OrdinalIgnoreCase)
                            && string.Equals(val, "true", StringComparison.OrdinalIgnoreCase))
                        {
                            conds.RemoveAt(i);
                            removedCount++;
                        }
                    }
                }

                if (removedCount > 0)
                {
                    var modifiedBytes = Encoding.UTF8.GetBytes(root.ToJsonString());
                    context.Request.Body = new MemoryStream(modifiedBytes);
                    context.Request.ContentLength = modifiedBytes.Length;
                    context.Request.Headers.Remove("Transfer-Encoding");
                    _logger.LogDebug("Jellyfin Nova removed {Count} false-positive IsAnamorphic condition(s) from PlaybackInfo request.", removedCount);
                    await _next(context).ConfigureAwait(false);
                    return;
                }
            }

            context.Request.Body.Position = 0;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "Jellyfin Nova failed to inspect PlaybackInfo request body.");
            if (context.Request.Body.CanSeek)
            {
                context.Request.Body.Position = 0;
            }
        }

        await _next(context).ConfigureAwait(false);
    }

    private static string BuildConfigCacheKey(string assetVersion, PluginConfiguration config)
    {
        var activeTheme = NormalizeActiveTheme(config.ActiveTheme);
        var nothingTop10Style = NormalizeNothingTop10Style(config.NothingTop10Style);
        var nothingDetailsStyle = NormalizeNothingDetailsStyle(config.NothingDetailsStyle);
        var accentColor = NormalizeAccentColor(config.AccentColor);
        var spotlightSource = NormalizeSpotlightSource(config.SpotlightSource);
        var collectionId = (config.SpotlightCollectionId ?? string.Empty).Trim();
        var perfMode = NormalizePerformanceMode(config.PerformanceMode);
        var hasProxyKeys = config.EnableExternalMetadataProxy
            && (!string.IsNullOrWhiteSpace(config.OmdbApiKey) || !string.IsNullOrWhiteSpace(config.TmdbApiKey));
        return string.Join(
            ":",
            assetVersion,
            config.Enabled,
            activeTheme,
            config.EnableSpotlight,
            config.ForceDarkTheme,
            accentColor,
            config.EnableTop10Row,
            nothingTop10Style,
            nothingDetailsStyle,
            config.EnableHoverTrailers,
            config.EnableLibraryBanner,
            config.EnableCustomVideoOsd,
            config.EnableHeroThemeVideo,
            spotlightSource,
            collectionId,
            perfMode,
            hasProxyKeys);
    }

    private static (byte[] Bytes, string? ContentEncoding, string ETag) SelectEncodedPayload(AssetEntry entry, string acceptEncoding)
    {
        if (acceptEncoding.Contains("br", StringComparison.OrdinalIgnoreCase) && entry.Brotli.Length < entry.Raw.Length)
        {
            return (entry.Brotli, "br", $"\"{entry.ETagBase}-br\"");
        }

        if (acceptEncoding.Contains("gzip", StringComparison.OrdinalIgnoreCase) && entry.Gzip.Length < entry.Raw.Length)
        {
            return (entry.Gzip, "gzip", $"\"{entry.ETagBase}-gz\"");
        }

        return (entry.Raw, null, $"\"{entry.ETagBase}-id\"");
    }

    private static async Task ServeEmbeddedAssetAsync(HttpContext context, string assetVersion, PluginConfiguration config, string fileName, string method)
    {
        if (fileName.Equals("version.json", StringComparison.OrdinalIgnoreCase))
        {
            var verKey = BuildConfigCacheKey(assetVersion, config);
            var cachedVer = _cachedVersion;
            byte[] payload;
            if (cachedVer is not null && string.Equals(cachedVer.Key, verKey, StringComparison.Ordinal))
            {
                payload = cachedVer.Payload;
            }
            else
            {
                var versionJson = BuildClientConfigJson(assetVersion, config);
                payload = Encoding.UTF8.GetBytes(versionJson);
                _cachedVersion = new CachedVersionEntry(verKey, payload);
            }

            context.Response.StatusCode = StatusCodes.Status200OK;
            context.Response.ContentType = "application/json; charset=utf-8";
            context.Response.Headers["Cache-Control"] = "no-store, no-cache, must-revalidate";
            context.Response.ContentLength = payload.Length;
            if (HttpMethods.IsGet(method))
            {
                await context.Response.Body.WriteAsync(payload).ConfigureAwait(false);
            }

            return;
        }

        if (!AssetContentTypes.TryGetValue(fileName, out var contentType))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        var entry = GetEmbeddedAssetEntry(fileName, assetVersion);
        if (entry is null)
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        var acceptEncoding = context.Request.Headers.AcceptEncoding.ToString();
        var (responseBytes, contentEncoding, etag) = SelectEncodedPayload(entry, acceptEncoding);

        context.Response.Headers["ETag"] = etag;
        context.Response.Headers["Vary"] = "Accept-Encoding";
        context.Response.Headers["Cache-Control"] = context.Request.Query.ContainsKey("v")
            ? "public, max-age=31536000, immutable"
            : "no-cache";

        var ifNoneMatch = context.Request.Headers.IfNoneMatch.ToString();
        if (!string.IsNullOrEmpty(ifNoneMatch) && ifNoneMatch.Contains(etag, StringComparison.Ordinal))
        {
            context.Response.StatusCode = StatusCodes.Status304NotModified;
            return;
        }

        context.Response.StatusCode = StatusCodes.Status200OK;
        context.Response.ContentType = contentType;
        if (contentEncoding is not null)
        {
            context.Response.Headers["Content-Encoding"] = contentEncoding;
        }

        context.Response.ContentLength = responseBytes.Length;
        if (HttpMethods.IsGet(method))
        {
            await context.Response.Body.WriteAsync(responseBytes).ConfigureAwait(false);
        }
    }

    private static bool TryExtractAssetFileName(string path, out string fileName)
    {
        fileName = string.Empty;

        foreach (var prefix in AssetPrefixes)
        {
            var idx = path.IndexOf(prefix, StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
            {
                var candidate = path.Substring(idx + prefix.Length);
                if (!string.IsNullOrEmpty(candidate) && !candidate.Contains('/') && !candidate.Contains('\\'))
                {
                    if (candidate.Equals("version.json", StringComparison.OrdinalIgnoreCase)
                        || AssetContentTypes.ContainsKey(candidate))
                    {
                        fileName = candidate.ToLowerInvariant();
                        return true;
                    }
                }
            }
        }

        return false;
    }

    private static bool IsWebIndexRequest(string path)
    {
        return path.Equals("/web/index.html", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/web/index.html", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/web/", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/web/", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/web", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/web", StringComparison.OrdinalIgnoreCase);
    }

    private static AssetEntry? GetEmbeddedAssetEntry(string fileName, string assetVersion)
    {
        var normalizedName = fileName.ToLowerInvariant();
        var cacheKey = $"{normalizedName}:{assetVersion}";
        if (CachedAssets.TryGetValue(cacheKey, out var cached))
        {
            return cached;
        }

        var assembly = typeof(NovaWebMiddleware).Assembly;
        var resourceName = ResourcePrefix + normalizedName;
        using var stream = assembly.GetManifestResourceStream(resourceName);
        if (stream is null)
        {
            return null;
        }

        byte[] raw;
        if (normalizedName.Equals("spotlight.html", StringComparison.OrdinalIgnoreCase))
        {
            using var reader = new StreamReader(stream, Encoding.UTF8);
            var html = reader.ReadToEnd();
            html = SpotlightCssHrefRegex.Replace(html, $"spotlight.css?v={assetVersion}");
            raw = Encoding.UTF8.GetBytes(html);
        }
        else
        {
            using var ms = new MemoryStream();
            stream.CopyTo(ms);
            raw = ms.ToArray();
        }

        if (raw.Length == 0)
        {
            return null;
        }

        byte[] gzip;
        byte[] brotli;
        if (normalizedName.EndsWith(".woff2", StringComparison.OrdinalIgnoreCase))
        {
            // WOFF2 is already Brotli-compressed; skip redundant re-compression
            gzip = raw;
            brotli = raw;
        }
        else
        {
            using (var gzOut = new MemoryStream())
            {
                using (var gz = new GZipStream(gzOut, CompressionLevel.Optimal, leaveOpen: true))
                {
                    gz.Write(raw, 0, raw.Length);
                }

                gzip = gzOut.ToArray();
            }

            using (var brOut = new MemoryStream())
            {
                using (var br = new BrotliStream(brOut, CompressionLevel.Optimal, leaveOpen: true))
                {
                    br.Write(raw, 0, raw.Length);
                }

                brotli = brOut.ToArray();
            }
        }

        var hashBytes = SHA256.HashData(raw);
        var etagBase = $"{Convert.ToHexString(hashBytes, 0, 8)}-{assetVersion}";
        var created = new AssetEntry(raw, gzip, brotli, etagBase);
        CachedAssets.TryAdd(cacheKey, created);
        return created;
    }

    private async Task HandleIndexHtmlInjectionAsync(HttpContext context, string assetVersion, PluginConfiguration config)
    {
        var clientAcceptEncoding = context.Request.Headers.AcceptEncoding.ToString();
        var clientIfNoneMatch = context.Request.Headers.IfNoneMatch.ToString();
        var configKey = BuildConfigCacheKey(assetVersion, config);

        // Fast path: if we already have a cached injected index.html for the current config and client ETag matches, return 304 immediately
        var cachedIndex = _cachedIndex;
        if (cachedIndex is not null
            && cachedIndex.Key.EndsWith("|" + configKey, StringComparison.Ordinal)
            && !string.IsNullOrEmpty(clientIfNoneMatch))
        {
            var (_, _, existingEtag) = SelectEncodedPayload(cachedIndex.Entry, clientAcceptEncoding);
            if (clientIfNoneMatch.Contains(existingEtag, StringComparison.Ordinal))
            {
                context.Response.Headers["ETag"] = existingEtag;
                context.Response.Headers["Vary"] = "Accept-Encoding";
                context.Response.Headers["Cache-Control"] = "no-cache";
                context.Response.StatusCode = StatusCodes.Status304NotModified;
                return;
            }
        }

        // Request uncompressed fresh response from downstream static file middleware
        context.Request.Headers.Remove("Accept-Encoding");
        context.Request.Headers.Remove("If-None-Match");
        context.Request.Headers.Remove("If-Modified-Since");

        var originalBody = context.Response.Body;
        await using var buffer = new MemoryStream();
        context.Response.Body = buffer;

        try
        {
            await _next(context).ConfigureAwait(false);

            buffer.Seek(0, SeekOrigin.Begin);

            var contentType = context.Response.ContentType ?? string.Empty;
            if (context.Response.StatusCode != StatusCodes.Status200OK
                || !contentType.Contains("text/html", StringComparison.OrdinalIgnoreCase))
            {
                context.Response.Body = originalBody;
                if (buffer.Length > 0)
                {
                    await buffer.CopyToAsync(originalBody).ConfigureAwait(false);
                }

                return;
            }

            string html = await ReadResponseTextAsync(buffer, context.Response.Headers["Content-Encoding"].ToString()).ConfigureAwait(false);

            if (!html.Contains("</body>", StringComparison.OrdinalIgnoreCase))
            {
                var rawBytes = Encoding.UTF8.GetBytes(html);
                context.Response.Body = originalBody;
                context.Response.Headers.Remove("Content-Encoding");
                context.Response.ContentLength = rawBytes.Length;
                await originalBody.WriteAsync(rawBytes).ConfigureAwait(false);
                return;
            }

            var rawHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(html)), 0, 8);
            var fullIndexKey = $"{rawHash}|{configKey}";

            var currentCached = _cachedIndex;
            AssetEntry entry;
            if (currentCached is not null && string.Equals(currentCached.Key, fullIndexKey, StringComparison.Ordinal))
            {
                entry = currentCached.Entry;
            }
            else
            {
                var modifiedHtml = InjectNovaMarkup(html, assetVersion, config);
                var modifiedBytes = Encoding.UTF8.GetBytes(modifiedHtml);

                byte[] gzip;
                using (var gzOut = new MemoryStream())
                {
                    using (var gz = new GZipStream(gzOut, CompressionLevel.Optimal, leaveOpen: true))
                    {
                        gz.Write(modifiedBytes, 0, modifiedBytes.Length);
                    }

                    gzip = gzOut.ToArray();
                }

                byte[] brotli;
                using (var brOut = new MemoryStream())
                {
                    using (var br = new BrotliStream(brOut, CompressionLevel.Optimal, leaveOpen: true))
                    {
                        br.Write(modifiedBytes, 0, modifiedBytes.Length);
                    }

                    brotli = brOut.ToArray();
                }

                var modHash = Convert.ToHexString(SHA256.HashData(modifiedBytes), 0, 8);
                var etagBase = $"nova-idx-{modHash}";
                entry = new AssetEntry(modifiedBytes, gzip, brotli, etagBase);
                _cachedIndex = new CachedIndexEntry(fullIndexKey, entry);
            }

            var (outBytes, outEncoding, outEtag) = SelectEncodedPayload(entry, clientAcceptEncoding);

            context.Response.Body = originalBody;
            context.Response.Headers.Remove("Content-Encoding");
            context.Response.Headers.Remove("Last-Modified");
            context.Response.Headers["ETag"] = outEtag;
            context.Response.Headers["Vary"] = "Accept-Encoding";
            context.Response.Headers["Cache-Control"] = "no-cache";

            if (!string.IsNullOrEmpty(clientIfNoneMatch) && clientIfNoneMatch.Contains(outEtag, StringComparison.Ordinal))
            {
                context.Response.ContentLength = null;
                context.Response.StatusCode = StatusCodes.Status304NotModified;
                return;
            }

            if (outEncoding is not null)
            {
                context.Response.Headers["Content-Encoding"] = outEncoding;
            }

            context.Response.ContentLength = outBytes.Length;
            await originalBody.WriteAsync(outBytes).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            // Client disconnected while reading/writing index.html
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Jellyfin Nova failed to inject web assets into index.html.");
            context.Response.Body = originalBody;
            if (buffer.Length > 0 && !context.Response.HasStarted && !context.RequestAborted.IsCancellationRequested)
            {
                buffer.Seek(0, SeekOrigin.Begin);
                await buffer.CopyToAsync(originalBody).ConfigureAwait(false);
            }
        }
        finally
        {
            context.Response.Body = originalBody;
        }
    }

    private static async Task<string> ReadResponseTextAsync(MemoryStream buffer, string contentEncoding)
    {
        Stream readStream = buffer;
        if (contentEncoding.Contains("gzip", StringComparison.OrdinalIgnoreCase))
        {
            readStream = new GZipStream(buffer, CompressionMode.Decompress, leaveOpen: true);
        }
        else if (contentEncoding.Contains("br", StringComparison.OrdinalIgnoreCase))
        {
            readStream = new BrotliStream(buffer, CompressionMode.Decompress, leaveOpen: true);
        }
        else if (contentEncoding.Contains("deflate", StringComparison.OrdinalIgnoreCase))
        {
            readStream = new DeflateStream(buffer, CompressionMode.Decompress, leaveOpen: true);
        }

        using var reader = new StreamReader(readStream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true, leaveOpen: true);
        var text = await reader.ReadToEndAsync().ConfigureAwait(false);
        if (!ReferenceEquals(readStream, buffer))
        {
            await readStream.DisposeAsync().ConfigureAwait(false);
        }

        return text;
    }

    private static string NormalizeActiveTheme(string? value)
    {
        var normalized = (value ?? string.Empty).Trim().ToLowerInvariant();
        if (normalized == "nothing")
        {
            return "nothing";
        }

        return "nova";
    }

    private static string NormalizeNothingTop10Style(string? value)
    {
        var normalized = (value ?? string.Empty).Trim().ToLowerInvariant();
        return normalized == "interactive" ? "interactive" : "carousel";
    }

    private static string NormalizeNothingDetailsStyle(string? value)
    {
        var normalized = (value ?? string.Empty).Trim().ToLowerInvariant();
        return normalized == "poster" ? "poster" : "editorial";
    }

    private static string NormalizeAccentColor(string? value)
    {
        var trimmed = (value ?? string.Empty).Trim();
        return HexColorRegex.IsMatch(trimmed) ? trimmed.ToLowerInvariant() : "#00d26a";
    }

    private static string NormalizeSpotlightSource(string? value)
    {
        var normalized = (value ?? string.Empty).Trim().ToLowerInvariant();
        return normalized is "latest" or "random" or "toprated" or "collection" ? normalized : "latest";
    }

    private static string NormalizePerformanceMode(string? value)
    {
        var normalized = (value ?? string.Empty).Trim().ToLowerInvariant();
        return normalized is "off" or "auto" or "on" ? normalized : "auto";
    }

    private static string BuildClientConfigJson(string assetVersion, PluginConfiguration config)
    {
        var payload = new
        {
            version = assetVersion,
            enabled = config.Enabled,
            activeTheme = NormalizeActiveTheme(config.ActiveTheme),
            enableSpotlight = config.EnableSpotlight,
            forceDarkTheme = config.ForceDarkTheme,
            accentColor = NormalizeAccentColor(config.AccentColor),
            enableTop10Row = config.EnableTop10Row,
            nothingTop10Style = NormalizeNothingTop10Style(config.NothingTop10Style),
            nothingDetailsStyle = NormalizeNothingDetailsStyle(config.NothingDetailsStyle),
            enableHoverTrailers = config.EnableHoverTrailers,
            enableLibraryBanner = config.EnableLibraryBanner,
            enableCustomVideoOsd = config.EnableCustomVideoOsd,
            enableHeroThemeVideo = config.EnableHeroThemeVideo,
            spotlightSource = NormalizeSpotlightSource(config.SpotlightSource),
            spotlightCollectionId = (config.SpotlightCollectionId ?? string.Empty).Trim(),
            performanceMode = NormalizePerformanceMode(config.PerformanceMode),
            enableExternalMetadataProxy = config.EnableExternalMetadataProxy
                && (!string.IsNullOrWhiteSpace(config.OmdbApiKey) || !string.IsNullOrWhiteSpace(config.TmdbApiKey))
        };
        return JsonSerializer.Serialize(payload);
    }

    private static bool TryExtractProxyEndpoint(string path, out string endpoint)
    {
        endpoint = string.Empty;
        string[] proxyPrefixes = { "/NovaUI/api/", "/web/nova/api/", "/web/ui/api/" };
        foreach (var prefix in proxyPrefixes)
        {
            var idx = path.IndexOf(prefix, StringComparison.OrdinalIgnoreCase);
            if (idx >= 0)
            {
                var candidate = path.Substring(idx + prefix.Length).Trim('/');
                if (candidate.Equals("rating", StringComparison.OrdinalIgnoreCase)
                    || candidate.Equals("tmdb-videos", StringComparison.OrdinalIgnoreCase)
                    || candidate.Equals("tmdb-images", StringComparison.OrdinalIgnoreCase))
                {
                    endpoint = candidate.ToLowerInvariant();
                    return true;
                }
            }
        }

        return false;
    }

    private static bool HasClientAuthHeader(HttpRequest request)
    {
        return !string.IsNullOrWhiteSpace(request.Headers["X-Emby-Token"].ToString())
            || !string.IsNullOrWhiteSpace(request.Headers["Authorization"].ToString())
            || !string.IsNullOrWhiteSpace(request.Headers["X-MediaBrowser-Token"].ToString());
    }

    private static async Task<bool> IsRequestAuthorizedAsync(HttpContext context)
    {
        if (!HasClientAuthHeader(context.Request))
        {
            return false;
        }

        var authContext = context.RequestServices.GetService<IAuthorizationContext>();
        if (authContext is null)
        {
            return false;
        }

        try
        {
            var authInfo = await authContext.GetAuthorizationInfo(context).ConfigureAwait(false);
            return authInfo is not null && (authInfo.IsAuthenticated || authInfo.IsApiKey);
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static void SetProxyCache(string key, byte[] payload, TimeSpan ttl)
    {
        var now = DateTimeOffset.UtcNow;
        if (ProxyCache.Count >= 1000)
        {
            foreach (var kv in ProxyCache)
            {
                if (kv.Value.ExpiresAt <= now)
                {
                    ProxyCache.TryRemove(kv.Key, out _);
                }
            }

            if (ProxyCache.Count >= 1000)
            {
                ProxyCache.Clear();
            }
        }

        ProxyCache[key] = new ProxyCacheEntry(payload, now.Add(ttl));
    }

    private async Task HandleMetadataProxyAsync(HttpContext context, PluginConfiguration config, string endpoint)
    {
        if (!await IsRequestAuthorizedAsync(context).ConfigureAwait(false))
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }

        var omdbKey = (config.OmdbApiKey ?? string.Empty).Trim();
        var tmdbKey = (config.TmdbApiKey ?? string.Empty).Trim();
        if (!config.EnableExternalMetadataProxy || (string.IsNullOrEmpty(omdbKey) && string.IsNullOrEmpty(tmdbKey)))
        {
            await WriteProxyJsonAsync(context, Encoding.UTF8.GetBytes("{}"), 300).ConfigureAwait(false);
            return;
        }

        var query = context.Request.Query;
        var ct = context.RequestAborted;

        try
        {
            if (endpoint == "rating")
            {
                var rawImdb = query["imdbId"].ToString().Trim();
                var rawTmdb = query["tmdbId"].ToString().Trim();
                var title = query["title"].ToString().Trim();
                var year = query["year"].ToString().Trim();
                var mediaType = query["type"].ToString().Trim().ToLowerInvariant() == "series" ? "series" : "movie";

                var imdbId = ImdbIdRegex.IsMatch(rawImdb) ? rawImdb.ToLowerInvariant() : string.Empty;
                var tmdbId = NumericIdRegex.IsMatch(rawTmdb) ? rawTmdb : string.Empty;
                var safeYear = YearRegex.IsMatch(year) ? year : string.Empty;
                if (title.Length > 120)
                {
                    title = title.Substring(0, 120);
                }

                var cacheKey = $"rating:{mediaType}:{imdbId}:{tmdbId}:{title.ToLowerInvariant()}:{safeYear}:{!string.IsNullOrEmpty(omdbKey)}:{!string.IsNullOrEmpty(tmdbKey)}";
                if (ProxyCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresAt > DateTimeOffset.UtcNow)
                {
                    await WriteProxyJsonAsync(context, cached.Payload, 3600).ConfigureAwait(false);
                    return;
                }

                var result = await FetchRatingServerSideAsync(imdbId, tmdbId, title, safeYear, mediaType, omdbKey, tmdbKey, ct).ConfigureAwait(false);
                var payload = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(result));
                SetProxyCache(cacheKey, payload, TimeSpan.FromHours(result.score is not null ? 24 : 2));
                await WriteProxyJsonAsync(context, payload, 3600).ConfigureAwait(false);
                return;
            }

            if (endpoint == "tmdb-videos")
            {
                var rawTmdb = query["tmdbId"].ToString().Trim();
                var mediaType = query["type"].ToString().Trim().ToLowerInvariant() == "tv" ? "tv" : "movie";
                if (!NumericIdRegex.IsMatch(rawTmdb) || string.IsNullOrEmpty(tmdbKey))
                {
                    await WriteProxyJsonAsync(context, Encoding.UTF8.GetBytes("{\"youtubeId\":null}"), 300).ConfigureAwait(false);
                    return;
                }

                var cacheKey = $"videos:{mediaType}:{rawTmdb}";
                if (ProxyCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresAt > DateTimeOffset.UtcNow)
                {
                    await WriteProxyJsonAsync(context, cached.Payload, 3600).ConfigureAwait(false);
                    return;
                }

                var youtubeId = await FetchTmdbTrailerKeyAsync(rawTmdb, mediaType, tmdbKey, ct).ConfigureAwait(false);
                var payload = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { youtubeId }));
                SetProxyCache(cacheKey, payload, TimeSpan.FromHours(youtubeId is not null ? 24 : 2));
                await WriteProxyJsonAsync(context, payload, 3600).ConfigureAwait(false);
                return;
            }

            if (endpoint == "tmdb-images")
            {
                var rawTmdb = query["tmdbId"].ToString().Trim();
                var mediaType = query["type"].ToString().Trim().ToLowerInvariant() == "tv" ? "tv" : "movie";
                var kind = query["kind"].ToString().Trim().ToLowerInvariant() == "posters" ? "posters" : "backdrops";
                if (!NumericIdRegex.IsMatch(rawTmdb) || string.IsNullOrEmpty(tmdbKey))
                {
                    await WriteProxyJsonAsync(context, Encoding.UTF8.GetBytes("{\"urls\":[]}"), 300).ConfigureAwait(false);
                    return;
                }

                var cacheKey = $"images:{mediaType}:{kind}:{rawTmdb}";
                if (ProxyCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresAt > DateTimeOffset.UtcNow)
                {
                    await WriteProxyJsonAsync(context, cached.Payload, 3600).ConfigureAwait(false);
                    return;
                }

                var urls = await FetchTmdbImagesAsync(rawTmdb, mediaType, kind, tmdbKey, ct).ConfigureAwait(false);
                var payload = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { urls }));
                SetProxyCache(cacheKey, payload, TimeSpan.FromHours(urls.Count > 0 ? 24 : 2));
                await WriteProxyJsonAsync(context, payload, 3600).ConfigureAwait(false);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogDebug(ex, "Jellyfin Nova metadata proxy request failed for {Endpoint}.", endpoint);
            await WriteProxyJsonAsync(context, Encoding.UTF8.GetBytes("{}"), 60).ConfigureAwait(false);
        }
    }

    private static async Task WriteProxyJsonAsync(HttpContext context, byte[] payload, int maxAgeSeconds)
    {
        context.Response.StatusCode = StatusCodes.Status200OK;
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers["Cache-Control"] = $"private, max-age={maxAgeSeconds}";
        context.Response.ContentLength = payload.Length;
        await context.Response.Body.WriteAsync(payload).ConfigureAwait(false);
    }

    private sealed record RatingProxyResult(string? score, string? source);

    private static async Task<RatingProxyResult> FetchRatingServerSideAsync(
        string imdbId,
        string tmdbId,
        string title,
        string year,
        string mediaType,
        string omdbKey,
        string tmdbKey,
        CancellationToken ct)
    {
        var tmdbSegment = mediaType == "series" ? "tv" : "movie";

        if (string.IsNullOrEmpty(imdbId) && !string.IsNullOrEmpty(tmdbId) && !string.IsNullOrEmpty(tmdbKey))
        {
            try
            {
                using var res = await MetadataHttpClient.GetAsync(
                    $"https://api.themoviedb.org/3/{tmdbSegment}/{tmdbId}/external_ids?api_key={Uri.EscapeDataString(tmdbKey)}",
                    ct).ConfigureAwait(false);
                if (res.IsSuccessStatusCode)
                {
                    await using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                    using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("imdb_id", out var idProp) && idProp.ValueKind == JsonValueKind.String)
                    {
                        var candidate = (idProp.GetString() ?? string.Empty).Trim();
                        if (ImdbIdRegex.IsMatch(candidate))
                        {
                            imdbId = candidate;
                        }
                    }
                }
            }
            catch
            {
                // Ignore transient upstream errors and continue fallback chain
            }
        }

        if (!string.IsNullOrEmpty(omdbKey))
        {
            string? omdbUrl = null;
            if (!string.IsNullOrEmpty(imdbId))
            {
                omdbUrl = $"https://www.omdbapi.com/?i={Uri.EscapeDataString(imdbId)}&type={mediaType}&apikey={Uri.EscapeDataString(omdbKey)}";
            }
            else if (!string.IsNullOrEmpty(title))
            {
                var yParam = !string.IsNullOrEmpty(year) ? $"&y={year}" : string.Empty;
                omdbUrl = $"https://www.omdbapi.com/?t={Uri.EscapeDataString(title)}{yParam}&type={mediaType}&apikey={Uri.EscapeDataString(omdbKey)}";
            }

            if (omdbUrl is not null)
            {
                try
                {
                    using var res = await MetadataHttpClient.GetAsync(omdbUrl, ct).ConfigureAwait(false);
                    if (res.IsSuccessStatusCode)
                    {
                        await using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                        using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
                        if (doc.RootElement.TryGetProperty("Response", out var respProp)
                            && string.Equals(respProp.GetString(), "True", StringComparison.OrdinalIgnoreCase)
                            && doc.RootElement.TryGetProperty("imdbRating", out var ratingProp)
                            && ratingProp.ValueKind == JsonValueKind.String
                            && double.TryParse(ratingProp.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed)
                            && parsed > 0)
                        {
                            return new RatingProxyResult(parsed.ToString("0.0", CultureInfo.InvariantCulture), "IMDb");
                        }
                    }
                }
                catch
                {
                    // Continue to TMDb fallback
                }
            }
        }

        if (!string.IsNullOrEmpty(tmdbId) && !string.IsNullOrEmpty(tmdbKey))
        {
            try
            {
                using var res = await MetadataHttpClient.GetAsync(
                    $"https://api.themoviedb.org/3/{tmdbSegment}/{tmdbId}?api_key={Uri.EscapeDataString(tmdbKey)}",
                    ct).ConfigureAwait(false);
                if (res.IsSuccessStatusCode)
                {
                    await using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
                    using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
                    if (doc.RootElement.TryGetProperty("vote_average", out var voteProp)
                        && voteProp.ValueKind == JsonValueKind.Number
                        && voteProp.TryGetDouble(out var voteAvg)
                        && voteAvg > 0)
                    {
                        return new RatingProxyResult(voteAvg.ToString("0.0", CultureInfo.InvariantCulture), "TMDb");
                    }
                }
            }
            catch
            {
                // Ignore
            }
        }

        return new RatingProxyResult(null, null);
    }

    private static async Task<string?> FetchTmdbTrailerKeyAsync(string tmdbId, string mediaType, string tmdbKey, CancellationToken ct)
    {
        using var res = await MetadataHttpClient.GetAsync(
            $"https://api.themoviedb.org/3/{mediaType}/{tmdbId}/videos?api_key={Uri.EscapeDataString(tmdbKey)}",
            ct).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            return null;
        }

        await using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
        if (!doc.RootElement.TryGetProperty("results", out var results) || results.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        string? officialTrailer = null;
        string? anyTrailer = null;
        string? anyTeaser = null;
        string? anyYoutube = null;

        foreach (var item in results.EnumerateArray())
        {
            var site = item.TryGetProperty("site", out var sProp) ? sProp.GetString() : null;
            var key = item.TryGetProperty("key", out var kProp) ? kProp.GetString() : null;
            if (!string.Equals(site, "YouTube", StringComparison.OrdinalIgnoreCase) || string.IsNullOrWhiteSpace(key))
            {
                continue;
            }

            var type = item.TryGetProperty("type", out var tProp) ? tProp.GetString() : null;
            var official = item.TryGetProperty("official", out var oProp) && oProp.ValueKind == JsonValueKind.True;

            anyYoutube ??= key;
            if (string.Equals(type, "Trailer", StringComparison.OrdinalIgnoreCase))
            {
                anyTrailer ??= key;
                if (official)
                {
                    officialTrailer ??= key;
                }
            }
            else if (string.Equals(type, "Teaser", StringComparison.OrdinalIgnoreCase))
            {
                anyTeaser ??= key;
            }
        }

        return officialTrailer ?? anyTrailer ?? anyTeaser ?? anyYoutube;
    }

    private static async Task<List<string>> FetchTmdbImagesAsync(string tmdbId, string mediaType, string kind, string tmdbKey, CancellationToken ct)
    {
        var urls = new List<string>();
        using var res = await MetadataHttpClient.GetAsync(
            $"https://api.themoviedb.org/3/{mediaType}/{tmdbId}/images?api_key={Uri.EscapeDataString(tmdbKey)}",
            ct).ConfigureAwait(false);
        if (!res.IsSuccessStatusCode)
        {
            return urls;
        }

        await using var stream = await res.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
        using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct).ConfigureAwait(false);
        if (!doc.RootElement.TryGetProperty(kind, out var arr) || arr.ValueKind != JsonValueKind.Array)
        {
            return urls;
        }

        var size = kind == "posters" ? "w500" : "w1280";
        foreach (var item in arr.EnumerateArray())
        {
            if (urls.Count >= 12)
            {
                break;
            }

            if (item.TryGetProperty("file_path", out var pathProp) && pathProp.ValueKind == JsonValueKind.String)
            {
                var fp = pathProp.GetString();
                if (!string.IsNullOrWhiteSpace(fp) && fp.StartsWith('/'))
                {
                    urls.Add($"https://image.tmdb.org/t/p/{size}{fp}");
                }
            }
        }

        return urls;
    }

    private static string InjectNovaMarkup(string html, string ver, PluginConfiguration config)
    {
        var configJson = BuildClientConfigJson(ver, config);
        var activeTheme = NormalizeActiveTheme(config.ActiveTheme);

        // Strip any legacy manual setup tags so nothing loads twice
        html = LegacyAssetTagRegex.Replace(html, string.Empty);

        // Synchronously tag <html> with the active theme before first paint to prevent FOUC
        var themePreTagScript =
            $"    <script>try{{document.documentElement.setAttribute('data-nova-theme','{activeTheme}');document.documentElement.classList.add('nova-theme-{activeTheme}');}}catch(e){{}}</script>\n";

        string themeCssLinks;
        string themeJsScripts;
        if (activeTheme == "nothing")
        {
            themeCssLinks = $"    <link rel=\"stylesheet\" href=\"ui/nothing.css?v={ver}\">\n";
            themeJsScripts = $"    <script src=\"ui/nothing.js?v={ver}\" defer></script>\n";
        }
        else
        {
            var spotlightCssLink = config.EnableSpotlight
                ? $"    <link rel=\"stylesheet\" href=\"ui/spotlight.css?v={ver}\">\n"
                : string.Empty;
            var spotlightJsScript = config.EnableSpotlight
                ? $"    <script src=\"ui/spotlight.js?v={ver}\" defer></script>\n"
                : string.Empty;

            themeCssLinks =
                $"    <link rel=\"stylesheet\" href=\"ui/abyss.css?v={ver}\">\n" +
                $"    <link rel=\"stylesheet\" href=\"ui/library-banner.css?v={ver}\">\n" +
                $"    <link rel=\"stylesheet\" href=\"ui/movie-details.css?v={ver}\">\n" +
                spotlightCssLink;

            themeJsScripts =
                spotlightJsScript +
                $"    <script src=\"ui/library-banner.js?v={ver}\" defer></script>\n" +
                $"    <script src=\"ui/movie-details.js?v={ver}\" defer></script>\n";
        }

        var headAssets =
            (html.Contains("is-jmp-app", StringComparison.OrdinalIgnoreCase) ? string.Empty : HeadPreloadSnippet + "\n") +
            "    <!-- Jellyfin Nova Head Start -->\n" +
            themePreTagScript +
            $"    <script>window.__NOVA_CONFIG__={configJson};</script>\n" +
            themeCssLinks +
            "    <!-- Jellyfin Nova Head End -->\n";

        var headCloseIndex = html.LastIndexOf("</head>", StringComparison.OrdinalIgnoreCase);
        if (headCloseIndex >= 0)
        {
            html = html.Insert(headCloseIndex, headAssets);
        }

        // Load nova-boot.js and abyss-state.js FIRST (so :has() guard & config flags run before theme scripts)
        var bodySnippet =
            "\n    <!-- Jellyfin Nova Plugin Start -->\n" +
            (headCloseIndex < 0
                ? themePreTagScript +
                  $"    <script>window.__NOVA_CONFIG__={configJson};</script>\n" +
                  themeCssLinks
                : string.Empty) +
            $"    <script src=\"ui/nova-boot.js?v={ver}\" defer></script>\n" +
            $"    <script src=\"ui/abyss-state.js?v={ver}\" defer></script>\n" +
            themeJsScripts +
            "    <!-- Jellyfin Nova Plugin End -->\n";

        var bodyCloseIndex = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);
        if (bodyCloseIndex >= 0)
        {
            html = html.Insert(bodyCloseIndex, bodySnippet);
        }

        return html;
    }
}
