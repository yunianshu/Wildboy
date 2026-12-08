package com.wildboy;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/auth/session")
public class MiniProgramSessionController {
  public record Credentials(String token, String renewalToken) {}
  private final MiniProgramSessionService sessions;
  public MiniProgramSessionController(MiniProgramSessionService sessions) { this.sessions = sessions; }

  @PostMapping("/enroll")
  MiniProgramSessionService.Lease enroll(@RequestBody Credentials input) {
    return sessions.enroll(input.token());
  }
  @PostMapping("/renew")
  MiniProgramSessionService.Lease renew(@RequestBody Credentials input) {
    return sessions.renew(input.renewalToken());
  }
  @PostMapping("/revoke")
  ResponseEntity<Void> revoke(@RequestBody Credentials input) {
    sessions.revoke(input.token(), input.renewalToken());
    return ResponseEntity.noContent().build();
  }
}
