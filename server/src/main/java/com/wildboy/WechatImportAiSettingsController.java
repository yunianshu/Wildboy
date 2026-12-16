package com.wildboy;

import jakarta.validation.Valid;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin/settings/wechat-import-ai")
class WechatImportAiSettingsController {
  private final WechatImportAiSettings settings;
  WechatImportAiSettingsController(WechatImportAiSettings settings) { this.settings = settings; }

  @GetMapping
  ResponseEntity<WechatImportAiSettings.Status> status() {
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(settings.status());
  }

  @PutMapping
  ResponseEntity<WechatImportAiSettings.Status> save(@Valid @RequestBody WechatImportAiSettings.Input input) {
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(settings.save(input));
  }
}
