package com.wildboy;

import java.io.*;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import javax.imageio.ImageIO;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.*;
import org.springframework.stereotype.Service;

@Service
public class WechatImageImporter {
  private static final Set<String> HOSTS = Set.of("mmbiz.qpic.cn", "mmbiz.qlogo.cn", "mmecoa.qpic.cn");
  private static final int MAX_REMOTE_BYTES = 12 * 1024 * 1024;
  private static final Duration TIMEOUT = Duration.ofSeconds(5);
  private final HttpClient client = HttpClient.newBuilder()
      .connectTimeout(Duration.ofSeconds(3)).followRedirects(HttpClient.Redirect.NEVER).build();
  private final MediaService media;

  public WechatImageImporter(MediaService media) { this.media = media; }

  public static boolean supports(String url) {
    if (url == null || url.length() > 4096) return false;
    try {
      URI uri = URI.create(url);
      return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
          && (HOSTS.contains(uri.getHost().toLowerCase(Locale.ROOT))
              || ("img.xiumi.us".equalsIgnoreCase(uri.getHost())
                  && uri.getRawPath().matches("/xmi/ua/[A-Za-z0-9_-]+/i/[A-Za-z0-9_-]+[.][A-Za-z0-9]+")))
          && uri.getRawUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
    } catch (IllegalArgumentException e) { return false; }
  }

  public String localize(String httpsUrl) {
    if (!supports(httpsUrl)) {
      throw new ApiException(400, "INVALID_WECHAT_IMAGE_URL", "请选择公众号或秀米原文中的图片");
    }
    return media.storeImage(normalize(download(URI.create(httpsUrl))));
  }

  boolean stored(String url) {
    if (url == null || !url.matches("/assets/uploads/[0-9a-f-]{36}\\.png")) return false;
    return java.nio.file.Files.isRegularFile(media.root().resolve(url.substring("/assets/uploads/".length())));
  }

  private byte[] download(URI uri) {
    var request = HttpRequest.newBuilder(uri).GET().timeout(TIMEOUT)
        .header("Accept", "image/png, image/jpeg, image/webp")
        .header("Referer", "img.xiumi.us".equalsIgnoreCase(uri.getHost())
            ? "https://b.xiumius.cn/" : "https://mp.weixin.qq.com/").build();
    var future = client.sendAsync(request, boundedBody(MAX_REMOTE_BYTES));
    try {
      return future.get(TIMEOUT.toMillis(), TimeUnit.MILLISECONDS).body();
    } catch (TimeoutException e) {
      future.cancel(true);
      throw unavailable();
    } catch (InterruptedException e) {
      future.cancel(true);
      Thread.currentThread().interrupt();
      throw unavailable();
    } catch (ExecutionException e) {
      for (Throwable cause = e.getCause(); cause != null; cause = cause.getCause()) {
        if (cause instanceof ApiException api) throw api;
      }
      throw unavailable();
    }
  }

  // Check each delivered chunk as well as Content-Length, including chunked CDN responses.
  static HttpResponse.BodyHandler<byte[]> boundedBody() {
    return boundedBody(MediaService.MAX_BYTES);
  }

  static HttpResponse.BodyHandler<byte[]> boundedBody(int maxBytes) {
    return info -> {
      if (info.statusCode() != 200) throw unavailable();
      if (info.headers().firstValueAsLong("Content-Length").orElse(-1) > maxBytes)
        throw MediaService.invalid();
      var output = new ByteArrayOutputStream();
      var subscriber = HttpResponse.BodySubscribers.ofByteArrayConsumer(chunk -> chunk.ifPresent(bytes -> {
        if (bytes.length > maxBytes - output.size()) throw MediaService.invalid();
        output.writeBytes(bytes);
      }));
      return HttpResponse.BodySubscribers.mapping(subscriber, done -> output.toByteArray());
    };
  }

  // Keep the existing upload storage format, but fit imported pictures before
  // passing them to it. Do not loosen the normal upload or CDN host rules.
  static byte[] normalize(byte[] bytes) {
    if (bytes.length == 0 || bytes.length > MAX_REMOTE_BYTES) throw MediaService.invalid();
    try (var stream = ImageIO.createImageInputStream(new ByteArrayInputStream(bytes))) {
      var readers = ImageIO.getImageReaders(stream);
      if (!readers.hasNext()) throw MediaService.invalid();
      var reader = readers.next();
      try {
        var format = reader.getFormatName().toLowerCase(Locale.ROOT);
        if (!Set.of("png", "jpeg", "webp").contains(format)) throw MediaService.invalid();
        reader.setInput(stream, true, true);
        int w = reader.getWidth(0), h = reader.getHeight(0);
        if (w < 1 || h < 1 || w > 12000 || h > 12000 || (long) w * h > 32000000)
          throw MediaService.invalid();
        var read = reader.getDefaultReadParam();
        int sample = Math.max(1, Math.max(w, h) / 2600);
        if (sample > 1) read.setSourceSubsampling(sample, sample, 0, 0);
        var source = reader.read(0, read);
        double factor = Math.min(1d, 2600d / Math.max(source.getWidth(), source.getHeight()));
        for (int attempt = 0; attempt < 7; attempt++, factor *= 0.76) {
          var output = new ByteArrayOutputStream();
          int width = Math.max(1, (int) (source.getWidth() * factor));
          int height = Math.max(1, (int) (source.getHeight() * factor));
          var image = new BufferedImage(width, height,
              source.getColorModel().hasAlpha() ? BufferedImage.TYPE_INT_ARGB : BufferedImage.TYPE_INT_RGB);
          var graphics = image.createGraphics();
          try {
            graphics.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            graphics.drawImage(source, 0, 0, width, height, null);
          } finally { graphics.dispose(); }
          if (ImageIO.write(image, "png", output) && output.size() <= MediaService.MAX_BYTES)
            return output.toByteArray();
        }
        throw MediaService.invalid();
      } finally { reader.dispose(); }
    } catch (IOException e) { throw MediaService.invalid(); }
  }

  private static ApiException unavailable() {
    return new ApiException(502, "WECHAT_IMAGE_UNAVAILABLE", "公众号图片下载失败，请重新导入或上传图片");
  }
}
