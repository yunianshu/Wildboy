package com.wildboy;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import java.util.*;
import java.util.concurrent.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin/content")
class WechatImportController {
  record Input(@NotBlank @Size(max = 1_000_000) String html) {}
  record Result(String html, List<String> warnings) {}
  private final WechatImageImporter images;
  // Bound concurrent decoding across administrators, including large WebP photos.
  private final Semaphore imageSlots = new Semaphore(2, true);

  // Short-lived successful link-import resources prevent duplicate media uploads on retry.
  private record CachedImage(String url, long expires) {}
  private final Map<String,CachedImage> articleCache = new LinkedHashMap<>(64, 0.75f, true);
  private synchronized String cached(String source) {
    var hit = articleCache.get(source);
    if (hit == null) return null;
    if (System.nanoTime() < hit.expires() && images.stored(hit.url())) return hit.url();
    articleCache.remove(source);
    return null;
  }
  private synchronized void remember(String source, String url) {
    articleCache.put(source, new CachedImage(url, System.nanoTime() + TimeUnit.MINUTES.toNanos(10)));
    while (articleCache.size() > 256) articleCache.remove(articleCache.keySet().iterator().next());
  }

  WechatImportController(WechatImageImporter images) { this.images = images; }

  @PostMapping("/wechat-import")
  Result importFragment(@Valid @RequestBody Input input) {
    return importFragment(input.html(), false);
  }

  Result importArticleFragment(String html) { return importFragment(html, true); }

  private Result importFragment(String html, boolean retry) {
    var fragment = WechatFragment.fromClipboard(html);
    if (!fragment.hasContent()) throw WechatFragment.invalid("未找到可粘贴的正文，请在公众号文章中选中文字或图片");
    var pictures = fragment.images();
    Map<String, CompletableFuture<String>> imported = new LinkedHashMap<>();
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(retry ? 38 : 18);
    int newDownloads = 0;
    try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
      for (var img : pictures) {
        String src = img.attr("src");
        if (!WechatImageImporter.supports(src) || imported.containsKey(src)) continue;
        String existing = retry ? cached(src) : null;
        if (existing != null) {
          imported.put(src, CompletableFuture.completedFuture(existing));
        } else {
          imported.put(src, newDownloads++ < 50
              ? CompletableFuture.supplyAsync(() -> copyImage(src, deadline, retry), workers)
              : CompletableFuture.completedFuture(src));
        }
      }
    }
    // Only the request thread edits the DOM. Repeated photos keep every original
    // position and share one upload even when downloads finish out of order.
    for (var img : pictures) {
      var result = imported.get(img.attr("src"));
      if (result != null) img.attr("src", result.join());
    }
    long remote = imported.entrySet().stream().filter(e -> e.getKey().equals(e.getValue().join())).count();
    if (remote > 0) fragment.warnings().add(remote + " 张正文图片未能保存到素材库，小程序可能无法显示；请重新导入或替换");
    return new Result(fragment.html(), fragment.warnings());
  }

  private String copyImage(String src, long deadline, boolean retry) {
    try {
      long remaining = deadline - System.nanoTime();
      if (remaining <= 0 || !imageSlots.tryAcquire(remaining, TimeUnit.NANOSECONDS)) return src;
      try {
        if (System.nanoTime() >= deadline) return src;
        String cached = retry ? cached(src) : null;
        if (cached != null) return cached;
        String url;
        try { url = images.localize(src); }
        catch (ApiException e) {
          if (!retry || e.status != 502 || System.nanoTime() >= deadline) throw e;
          url = images.localize(src);
        }
        if (retry) remember(src, url);
        return url;
      } finally {
        imageSlots.release();
      }
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return src;
    } catch (ApiException e) {
      return src;
    }
  }
}
