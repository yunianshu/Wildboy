package com.wildboy;

import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/admin")
public class AdminRosterController {
  public record Correction(@NotNull @Min(0) Long version, @NotBlank @Size(max=80) String participantName,
      @Size(max=30) String phone, @Size(max=18) String idNumber, @Size(max=200) String boardingPoint) {}

  private final AdminRosterService roster;

  public AdminRosterController(AdminRosterService roster) {
    this.roster = roster;
  }

  @PutMapping("/activities/{activityId}/registrations/{registrationId}/participants/{participantId}")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  void correct(@PathVariable String activityId, @PathVariable String registrationId, @PathVariable String participantId,
      @Valid @RequestBody Correction input, @AuthenticationPrincipal Models.User actor) {
    roster.correct(activityId, registrationId, participantId, input, actor.id());
  }

  @PutMapping("/activity-orders/{orderId}/participants/{participantId}")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  void correctOrder(@PathVariable String orderId, @PathVariable String participantId,
      @Valid @RequestBody Correction input, @AuthenticationPrincipal Models.User actor) {
    roster.correctOrder(orderId, participantId, input, actor.id());
  }

  @PostMapping("/activities/{activityId}/registrations/{registrationId}/cancel")
  @ResponseStatus(HttpStatus.NO_CONTENT)
  void cancel(@PathVariable String activityId, @PathVariable String registrationId,
      @Valid @RequestBody Models.VersionInput input, @AuthenticationPrincipal Models.User actor) {
    roster.cancel(activityId, registrationId, input.version(), actor.id());
  }
}
