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

  WechatImportController(WechatImageImporter images) { this.images = images; }

  @PostMapping("/wechat-import")
  Result importFragment(@Valid @RequestBody Input input) {
    var fragment = WechatFragment.fromClipboard(input.html());
    if (!fragment.hasContent()) throw WechatFragment.invalid("未找到可粘贴的正文，请在公众号文章中选中文字或图片");
    var pictures = fragment.images();
    Map<String, CompletableFuture<String>> imported = new LinkedHashMap<>();
    long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(18);
    try (var workers = Executors.newVirtualThreadPerTaskExecutor()) {
      for (var img : pictures) {
        String src = img.attr("src");
        if (!WechatImageImporter.supports(src) || imported.containsKey(src)) continue;
        imported.put(src, imported.size() < 50
            ? CompletableFuture.supplyAsync(() -> copyImage(src, deadline), workers)
            : CompletableFuture.completedFuture(src));
      }
    }
    // Only the request thread edits the DOM. Repeated photos keep every original
    // position and share one upload even when downloads finish out of order.
    for (var img : pictures) {
      var result = imported.get(img.attr("src"));
      if (result != null) img.attr("src", result.join());
    }
    long remote = imported.entrySet().stream().filter(e -> e.getKey().equals(e.getValue().join())).count();
    if (remote > 0) fragment.warnings().add(remote + " 张公众号图片未能保存到素材库，小程序可能无法显示；请重新导入或替换");
    return new Result(fragment.html(), fragment.warnings());
  }

  private String copyImage(String src, long deadline) {
    try {
      long remaining = deadline - System.nanoTime();
      if (remaining <= 0 || !imageSlots.tryAcquire(remaining, TimeUnit.NANOSECONDS)) return src;
      try {
        return System.nanoTime() < deadline ? images.localize(src) : src;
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
