package com.wildboy;

import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin/activity-price-presets")
public class ActivityPricePresetController {
  private final ActivityPricePresetService presets;

  public ActivityPricePresetController(ActivityPricePresetService presets) {
    this.presets = presets;
  }

  @GetMapping
  Models.Page<ActivityPricePresetService.Preset> list(@RequestParam(required = false) String query,
      @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "12") int size) {
    return presets.list(query, page, size);
  }

  @PostMapping
  ActivityPricePresetService.Preset create(@Valid @RequestBody ActivityPricePresetService.Input input,
      @AuthenticationPrincipal Models.User user) {
    return presets.create(input, user.id());
  }

  @PutMapping("/{id}")
  ActivityPricePresetService.Preset update(@PathVariable String id,
      @Valid @RequestBody ActivityPricePresetService.Input input, @AuthenticationPrincipal Models.User user) {
    return presets.update(id, input, user.id());
  }

  @DeleteMapping("/{id}")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  void delete(@PathVariable String id, @Valid @RequestBody Models.VersionInput input,
      @AuthenticationPrincipal Models.User user) {
    presets.delete(id, input.version(), user.id());
  }
}
