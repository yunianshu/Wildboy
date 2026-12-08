package com.wildboy;

import java.util.List;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import com.wildboy.Models.User;

@RestController
@RequestMapping("/api/v1")
class NewActivityNoticeController {
  private final NewActivityNoticeService service;
  NewActivityNoticeController(NewActivityNoticeService service) { this.service=service; }
  record Input(String templateId, boolean accepted) {}
  record Queued(int queued) {}

  @GetMapping("/me/new-activity-notices")
  NewActivityNoticeService.Subscription subscription(@AuthenticationPrincipal User user) {
    return service.subscription(user.id());
  }
  @PostMapping("/me/new-activity-notices")
  NewActivityNoticeService.Subscription subscribe(@AuthenticationPrincipal User user,@RequestBody Input input) {
    return service.setSubscription(user.id(),input.templateId(),input.accepted());
  }
  @GetMapping("/admin/new-activity-notices/activities")
  List<NewActivityNoticeService.Candidate> activities() { return service.candidates(); }
  @GetMapping("/admin/new-activity-notices")
  NewActivityNoticeService.Overview overview(@RequestParam(defaultValue="") String activityId) {
    return service.overview(activityId);
  }
  @PostMapping("/admin/new-activity-notices/{id}")
  Queued queue(@AuthenticationPrincipal User user,@PathVariable String id) {
    return new Queued(service.queue(id,user.id()));
  }
}
