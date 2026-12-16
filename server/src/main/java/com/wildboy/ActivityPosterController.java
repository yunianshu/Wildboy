package com.wildboy;

import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/activities")
public class ActivityPosterController {
  private final ActivityService activities;
  private final WechatActivityCodeService codes;

  public ActivityPosterController(ActivityService activities, WechatActivityCodeService codes) {
    this.activities = activities;
    this.codes = codes;
  }

  @GetMapping("/{id}/poster-code")
  ResponseEntity<WechatActivityCodeService.ActivityCode> activityCode(@PathVariable String id) {
    var activity = activities.get(id, false);
    return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(codes.forActivity(activity.id()));
  }
}
