package com.wildboy;

import static com.wildboy.ActivityOrderModels.*;
import com.wildboy.Models.ActivityPriceOption;
import com.wildboy.Models.ActivityPriceOptionInput;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.wechat.pay.java.service.payments.model.Transaction;
import java.time.OffsetDateTime;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Activity-specific settlement; never touches product stock or shop_order. */
@Service
public class ActivityOrderService {
  private static final long ABSENCE_CONFIRMATION_SECONDS=60;
  private record PaymentAttempt(OffsetDateTime attemptedAt,String merchantId,String appId,
      OffsetDateTime notFoundAt,boolean gatewaySeen) {}
  private final JdbcTemplate db;
  private final ActivityService activities;
  private final ActivityPricePresetService pricePresets;
  private final ActivityMemberPricingService memberPricing;
  private final WechatPayService pay;
  private final MembershipService memberships;
  private final LegalService legal;
  private final IdentityProtection identity;
  private final ObjectMapper json;
  private final TransactionTemplate tx;
  private final WechatShippingService shipping;
  private final ShippingReportService shippingReports;
  public ActivityOrderService(JdbcTemplate db, ActivityService activities, WechatPayService pay,
      ObjectMapper json, PlatformTransactionManager tm, MembershipService memberships, LegalService legal, IdentityProtection identity, WechatShippingService shipping, ShippingReportService shippingReports,
      ActivityPricePresetService pricePresets, ActivityMemberPricingService memberPricing) {
    this.legal=legal;this.identity=identity;this.memberships=memberships;this.db=db;this.activities=activities;this.pay=pay;this.json=json;this.tx=new TransactionTemplate(tm);this.shipping=shipping;this.shippingReports=shippingReports;
    this.pricePresets=pricePresets; this.memberPricing=memberPricing;
  }
  public Order get(String id,String user) {
    return db.query("SELECT o.*, (SELECT f.status FROM activity_order_refund f WHERE f.order_id=o.id AND f.is_current) AS refund_status"
        + " FROM activity_order o WHERE o.id=?"+(user==null?"":" AND user_id=?"),(r,n)-> {
      try {return new Order(r.getString("id"),r.getString("order_no"),r.getString("activity_id"),
          r.getString("activity_title"),r.getString("user_id"),r.getString("status"),r.getInt("party_size"),
          r.getInt("original_total_cents"),r.getInt("total_cents"),r.getString("currency"),
          json.readValue(r.getString("quote_json"),Quote.class),r.getString("payment_transaction_id"),
          r.getBoolean("payment_attempted"),r.getObject("expires_at",OffsetDateTime.class),r.getLong("version"),
          r.getObject("created_at", OffsetDateTime.class),r.getString("refund_status"));}
      catch(java.io.IOException e){throw new IllegalStateException("Invalid activity price snapshot",e);}
    },user==null?new Object[]{id}:new Object[]{id,user}).stream().findFirst().orElseThrow(ApiException::notFound);
  }
  public List<Models.Participant> participants(String id,String user) {
    var order = get(id,user);
    var participants = db.query("SELECT * FROM activity_order_roster WHERE order_id=? ORDER BY position", (r,n) ->
        new Models.Participant(r.getString("id"), r.getString("participant_name"), identity.masked(r.getString("id_number")),
            r.getString("phone"), r.getString("boarding_point"), null, r.getString("price_option_name")), id);
    return user == null ? participants : activities.withBoardingPointLabels(order.activityId(), participants);
  }
  public List<Models.Participant> maskedParticipants(String id) {
    return participants(id,null).stream().map(UserService::maskedParticipant).toList();
  }
  public List<Models.Participant> revealParticipants(String id,String actor) {
    requireAdmin(actor);
    return tx.execute(s->{
      var people=participants(id,null);
      activities.audit(actor,id,"ACTIVITY_CONTACTS_VIEW");
      return people;
    });
  }
  Order lock(String id,String user) {
    Order initial=get(id,user);
    activities.lock(initial.activityId());
    db.queryForList("SELECT id FROM activity_order WHERE id=? FOR UPDATE",String.class,id);
    return get(id,user);
  }

  private String requestFingerprint(String activityId,Models.RegistrationInput input) {
    if(input==null||input.participants()==null||input.participants().isEmpty())throw new ApiException(400,"PARTICIPANTS_REQUIRED","请填写参与人");
    var normalized = new ArrayList<List<Object>>();
    for (var p : input.participants()) {
      if (p == null) throw new ApiException(400, "INVALID_PARTICIPANT", "参与人信息不完整");
      var fields = new ArrayList<Object>(List.of(
          p.participantName() == null ? "" : p.participantName().strip(),
          p.idNumber() == null ? "" : p.idNumber().strip().toUpperCase(Locale.ROOT),
          p.phone() == null ? "" : p.phone().strip()));
      if (p.boardingPoint() != null && !p.boardingPoint().isBlank()) fields.add(p.boardingPoint().strip());
      if (p.priceOptionId() != null) fields.add(Map.of("priceOptionId", p.priceOptionId()));
      normalized.add(fields);
    }
    return fingerprint(Arrays.asList(activityId, normalized, input.privacyVersion(), input.termsVersion()));
  }

  private String fingerprint(Object value) {
    try {
      byte[] bytes = json.writeValueAsString(value).getBytes(java.nio.charset.StandardCharsets.UTF_8);
      return HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(bytes));
    } catch (java.io.IOException | java.security.NoSuchAlgorithmException e) {
      throw new IllegalStateException("Cannot hash activity order data", e);
    }
  }
  public Order byRequest(String key,String user) {
    var ids=db.queryForList("SELECT id FROM activity_order WHERE user_id=? AND request_key=?",String.class,user,key);
    if(ids.isEmpty())throw ApiException.notFound();return get(ids.getFirst(),user);
  }
  public Preview preview(String activityId,String user,int count) {
    return preview(activityId, user, count, List.of());
  }
  public Preview preview(String activityId, String user, int count, List<String> priceOptionIds) {
    return tx.execute(s->{
      lockBookingUser(user);
      return quoteLocked(activityId, user, count, priceOptionIds);
    });
  }
  private void lockBookingUser(String user) {
    // Serialize booking and membership changes without blocking the user foreign key
    // when activity notices or free registrations are written under the activity lock.
    if (db.queryForList("SELECT id FROM app_user WHERE id=? AND deleted_at IS NULL FOR NO KEY UPDATE",
        String.class,user).isEmpty()) throw new ApiException(401,"UNAUTHENTICATED","请重新登录");
  }
  private List<ActivityPriceOption> selectedPrices(Models.Activity activity, int count, List<String> ids) {
    if (activity.priceOptions().isEmpty()) {
      if (ids.stream().anyMatch(Objects::nonNull))
        throw ApiException.conflict("INVALID_ACTIVITY_PRICE_OPTION", "活动已改为统一价格，请刷新报名选项");
      return Collections.nCopies(count, new ActivityPriceOption(null, null, activity.priceCents()));
    }
    if (ids.size() != count || ids.stream().anyMatch(id -> id == null || id.isBlank()))
      throw new ApiException(400, "ACTIVITY_PRICE_OPTION_REQUIRED", "请为每位参与人选择报名档位");
    var options = indexPriceOptions(activity.priceOptions());
    var selected = ids.stream().map(options::get).toList();
    if (selected.contains(null))
      throw ApiException.conflict("INVALID_ACTIVITY_PRICE_OPTION", "报名档位已变化，请刷新后重新选择");
    return selected;
  }

  private static Map<String, ActivityPriceOption> indexPriceOptions(List<ActivityPriceOption> options) {
    var indexed = new HashMap<String, ActivityPriceOption>();
    for (var option : options) indexed.put(option.id(), option);
    return indexed;
  }

  private Preview quoteLocked(String activityId, String user, int count, List<String> priceOptionIds) {
    if(count<1||count>10000)throw new ApiException(400,"INVALID_PARTY_SIZE","报名人数无效");
    // Read the price before taking membership locks, then recheck under the activity lock.
    var initial=activities.get(activityId,false);
    var selected=selectedPrices(initial, count, priceOptionIds);
    var price=memberships.price(user,MembershipModels.Scope.ACTIVITY,initial.priceCents());
    String mode=memberships.activityParticipantPricing(user);
    var memberIdentity=memberships.me(user);
    var a=activities.lock(activityId);activities.enrollmentOpen(a);
    if (a.priceCents()!=initial.priceCents() || !a.priceOptions().equals(initial.priceOptions()))
      throw ApiException.conflict("ACTIVITY_PRICE_CHANGED","活动价格已更新，请重新报价");
    if ("MEMBER".equals(memberIdentity.customerType()) && memberIdentity.tierEnabled()) {
      var override=memberPricing.forTier(activityId,memberIdentity.tierId());
      if (override!=null) {
        price=memberships.activityOverridePrice(memberIdentity.tierId(),initial.priceCents(),override);
        mode=override.participantPricing();
      }
    }
    if(mode!=null&&!Set.of("ACCOUNT_ALL","ONE_BENEFIT").contains(mode))throw ApiException.conflict("INVALID_PRICING_POLICY","活动优惠范围尚未配置");
    int payingParticipants = (int) selected.stream().filter(option -> option.priceCents() > 0).count();
    int memberRemaining = mode == null ? 0 : "ACCOUNT_ALL".equals(mode) ? count : 1;
    var offer = a.earlyBird();
    int eligible = offer == null ? 0 : Math.min(payingParticipants, offer.remaining());
    int earlyRemaining = eligible;
    var quantities = new LinkedHashMap<PriceLine, Integer>();
    for (var option : selected) {
      int base = option.priceCents();
      PriceLine line;
      if (memberRemaining > 0 && (base > 0 || option.id() == null)) {
        var member = MembershipService.priceForBase(price, base);
        line = new PriceLine(base, 1, member.priceCents(), member.tierId(), member.tierName(),
            member.tierVersion(), member.pricingMode(), member.pricingValue(), null, option.id(), option.name());
        memberRemaining--;
      } else {
        line = new PriceLine(base, 1, base, null, null, null, null, null, null, option.id(), option.name());
      }
      if (base > 0 && earlyRemaining > 0) {
        line = applyEarlyBird(line, offer);
        earlyRemaining--;
      }
      quantities.merge(line, 1, Integer::sum);
    }
    var lines = quantities.entrySet().stream().map(line -> line.getKey().withQuantity(line.getValue())).toList();
    var earlyBird = offer == null ? null : new EarlyBirdQuote(offer.participantLimit(),
        offer.remaining(), eligible, offer.pricingMode(), offer.pricingValue(), offer.stackMember());
    String pricingMode = mode == null ? "BASE" : mode;
    String policy = earlyBird == null ? "ACTIVITY_V1:" + pricingMode : "ACTIVITY_V2:" + pricingMode + ":EARLY_BIRD";
    var quote = new Quote(lines, policy, earlyBird);
    String token = a.priceOptions().isEmpty() ? null : fingerprint(List.of(activityId, policy, lines));
    try{if(quote.originalTotal()>100000000||quote.total()>100000000)throw new ArithmeticException();
      return new Preview(count,quote.originalTotal(),quote.total(),"CNY",mode,quote,token);}
    catch(ArithmeticException e){throw new ApiException(400,"ORDER_AMOUNT_TOO_LARGE","报名总金额超出支持范围");}
  }
  private static int earlyBirdPrice(int basePriceCents, Models.EarlyBirdPricingMode mode, int pricingValue) {
    return switch(mode) {
      case REDUCTION -> Math.max(0,basePriceCents-pricingValue);
      case DISCOUNT -> (int)(((long)basePriceCents*pricingValue+5000)/10000);
    };
  }
  private static PriceLine applyEarlyBird(PriceLine line, Models.EarlyBirdOffer offer) {
    int standalone=earlyBirdPrice(line.unitPriceCents(),offer.pricingMode(),offer.pricingValue());
    int charged=offer.stackMember()
        ? earlyBirdPrice(line.chargedUnitPriceCents(),offer.pricingMode(),offer.pricingValue())
        : Math.min(line.chargedUnitPriceCents(),standalone);
    int saving=offer.stackMember()?line.chargedUnitPriceCents()-charged
        :Math.max(0,line.unitPriceCents()-standalone)-(line.unitPriceCents()-line.chargedUnitPriceCents());
    return new PriceLine(line.unitPriceCents(),line.quantity(),charged,line.tierId(),line.tierName(),
        line.tierVersion(),line.pricingMode(),line.pricingValue(),
        new EarlyBirdLine(standalone,Math.max(0,saving),offer.stackMember()), line.priceOptionId(), line.priceOptionName());
  }
  private void verifyEarlyBirdQuote(Models.Activity activity,Quote quote) {
    var expected=activity.earlyBird();
    var actual=quote.earlyBird();
    if(expected==null) {
      if(actual!=null||quote.lines().stream().anyMatch(line->line.earlyBird()!=null))
        throw ApiException.conflict("ACTIVITY_PRICE_CHANGED","早鸟优惠已变化，请重新确认");
      return;
    }
    int paying = quote.lines().stream().filter(line -> line.unitPriceCents() > 0).mapToInt(PriceLine::quantity).sum();
    int eligible=Math.min(paying,expected.remaining());
    if(actual==null||actual.participantLimit()!=expected.participantLimit()
        ||actual.remainingBeforeBooking()!=expected.remaining()||actual.eligibleParticipants()!=eligible
        ||actual.pricingMode()!=expected.pricingMode()||actual.pricingValue()!=expected.pricingValue()
        ||actual.stackMember()!=expected.stackMember()
        ||quote.lines().stream().filter(line->line.earlyBird()!=null).mapToInt(PriceLine::quantity).sum()!=eligible)
      throw ApiException.conflict("ACTIVITY_PRICE_CHANGED","早鸟优惠名额已变化，请重新确认");
  }
  public Order create(String activityId,String user,Models.RegistrationInput input,String key,int expectedTotalCents) {
    return create(activityId, user, input, key, expectedTotalCents, null);
  }
  public Order create(String activityId, String user, Models.RegistrationInput input, String key,
      int expectedTotalCents, String expectedQuoteToken) {
    return create(activityId,user,input,key,expectedTotalCents,expectedQuoteToken,false);
  }
  public Order create(String activityId, String user, Models.RegistrationInput input, String key,
      int expectedTotalCents, String expectedQuoteToken, boolean append) {
    return tx.execute(s->{
      lockBookingUser(user);
      String fingerprint=requestFingerprint(activityId,input);
      var previous=db.queryForList("SELECT id FROM activity_order WHERE user_id=? AND request_key=?",String.class,user,key);
      if(!previous.isEmpty()) {
        var order=get(previous.getFirst(),user);
        if(!order.activityId().equals(activityId)||!fingerprint.equals(db.queryForObject("SELECT request_fingerprint FROM activity_order WHERE id=?",String.class,order.id())))throw ApiException.conflict("IDEMPOTENCY_CONFLICT","请求标识已用于其他活动");return order;
      }
      var ids = input.participants().stream().map(Models.ParticipantInput::priceOptionId).toList();
      var preview = quoteLocked(activityId, user, ids.size(), ids);
      if (preview.totalCents() != expectedTotalCents || !Objects.equals(preview.quoteToken(), expectedQuoteToken))
        throw ApiException.conflict("ACTIVITY_PRICE_CHANGED", "报名价格已更新，请重新确认");
      return reserve(activityId,user,input,preview.quote(),key,append);
    });
  }
  public Models.Activity setPrice(String id,int price,long version,String actor) {
    return setPrice(id,price,version,actor,null);
  }
  public Models.Activity setPrice(String id,int price,long version,String actor,Models.EarlyBirdInput earlyBird) {
    return setPrice(id, price, version, actor, earlyBird, null);
  }
  public Models.Activity setPrice(String id, int price, long version, String actor,
      Models.EarlyBirdInput earlyBird, List<ActivityPriceOptionInput> priceOptions) {
    if(price<0||price>100000000)throw new ApiException(400,"INVALID_PRICE","活动价格超出范围");
    return tx.execute(s -> {
      var a = activities.lock(id);
      activities.checkVersion(a, version);
      var options = priceOptions == null ? a.priceOptions() : normalizePriceOptions(a.priceOptions(), priceOptions);
      if (priceOptions == null && !options.isEmpty() && price != a.priceCents())
        throw ApiException.conflict("ACTIVITY_PRICE_OPTIONS_CONFIGURED", "请在活动报名档位中调整价格");
      int minimum = options.stream().mapToInt(ActivityPriceOption::priceCents).min().orElse(price);
      boolean hasPaidPrice = options.isEmpty() ? price > 0 : options.stream().anyMatch(option -> option.priceCents() > 0);
      boolean usesOrders = price > 0 || !options.isEmpty();
      if (a.usesActivityOrders() != usesOrders && activities.hasEnrollmentHistory(id, a.registeredCount()))
        throw ApiException.conflict("ACTIVITY_HAS_REGISTRATIONS", "活动已有报名记录，暂不能切换报名方式，请使用「换时间重开一期」");
      var offer=earlyBird;
      if(offer==null&&a.earlyBird()!=null)offer=new Models.EarlyBirdInput(a.earlyBird().participantLimit(),
          a.earlyBird().pricingMode(),a.earlyBird().pricingValue(),a.earlyBird().stackMember());
      if(!hasPaidPrice) {
        if(earlyBird!=null&&earlyBird.participantLimit()>0)throw new ApiException(400,"INVALID_EARLY_BIRD","免费活动不能开启早鸟优惠");
        offer=null;
      }
      validateEarlyBird(a,offer);
      int limit=offer==null?0:offer.participantLimit();
      String mode=offer==null?"REDUCTION":offer.pricingMode().name();
      int value=offer==null?0:offer.pricingValue();
      boolean stack=offer==null||offer.stackMember();
      db.update("""
          UPDATE activity SET price_cents=?,price_options=?,early_bird_participant_limit=?,
              early_bird_pricing_mode=?,early_bird_pricing_value=?,early_bird_stack_member=?,
              version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?
          """, minimum, activities.priceOptionsJson(options), limit, mode, value, stack, id);
      if (priceOptions != null) pricePresets.remember(a.priceOptions(), options);
      activities.audit(actor,id,"ACTIVITY_PRICE_SET");
      if(earlyBird!=null)activities.audit(actor,id,"ACTIVITY_EARLY_BIRD_SET");
      return activities.get(id,true);});
  }

  private List<ActivityPriceOption> normalizePriceOptions(List<ActivityPriceOption> previous,
      List<ActivityPriceOptionInput> input) {
    if (input.size() > 30) throw new ApiException(400, "INVALID_ACTIVITY_PRICE_OPTION", "每个活动最多设置 30 个报名档位");
    var existing = indexPriceOptions(previous);
    var usedIds = new HashSet<String>();
    var usedNames = new HashSet<String>();
    var options = new ArrayList<ActivityPriceOption>();
    for (var item : input) {
      if (item == null || item.name() == null || item.name().isBlank() || item.name().length() > 40
          || item.priceCents() == null || item.priceCents() < 0 || item.priceCents() > 100000000)
        throw new ApiException(400, "INVALID_ACTIVITY_PRICE_OPTION", "请填写报名档位名称及有效价格");
      if (!usedNames.add(ActivityPricePresetService.nameKey(item.name())))
        throw new ApiException(400, "DUPLICATE_ACTIVITY_PRICE_OPTION", "同一活动的报名档位名称不能重复");
      String optionId = item.id();
      if (optionId == null) optionId = UUID.randomUUID().toString();
      else if (!existing.containsKey(optionId) || !usedIds.add(optionId))
        throw ApiException.conflict("INVALID_ACTIVITY_PRICE_OPTION", "报名档位已变化，请重新加载活动");
      options.add(new ActivityPriceOption(optionId, item.name().strip(), item.priceCents()));
    }
    return options;
  }
  private void validateEarlyBird(Models.Activity activity,Models.EarlyBirdInput offer) {
    if(offer==null||offer.participantLimit()==0)return;
    if(offer.pricingMode()==null||offer.participantLimit()<0||offer.participantLimit()>activity.capacity()
        ||offer.pricingValue()<1||offer.pricingValue()>100000000
        ||(offer.pricingMode()==Models.EarlyBirdPricingMode.DISCOUNT&&offer.pricingValue()>9999))
      throw new ApiException(400,"INVALID_EARLY_BIRD","早鸟人数不能超过活动人数；立减须大于0元，折扣须在0.001至9.999折之间");
    int used=activity.earlyBird()==null?0:activity.earlyBird().participantLimit()-activity.earlyBird().remaining();
    if(offer.participantLimit()<used)throw ApiException.conflict("EARLY_BIRD_BELOW_USED","早鸟人数不能少于已占用的 "+used+" 个优惠名额");
  }

  /** Internal server-only entry point. Caller must resolve the approved pricing policy first. */
  Order reserve(String activityId,String user,Models.RegistrationInput input,Quote quote,String key) {
    return reserve(activityId,user,input,quote,key,false);
  }
  private Order reserve(String activityId,String user,Models.RegistrationInput input,Quote quote,String key,boolean append) {
    if (key==null||!key.matches("[A-Za-z0-9_-]{8,80}")) throw new ApiException(400,"INVALID_IDEMPOTENCY_KEY","请提供有效请求标识");
    return tx.execute(s->{
      lockBookingUser(user);
      String fingerprint=requestFingerprint(activityId,input);
      var previous=db.queryForList("SELECT id FROM activity_order WHERE user_id=? AND request_key=?",String.class,user,key);
      if(!previous.isEmpty()) {
        Order order=get(previous.getFirst(),user);
        if(!order.activityId().equals(activityId)||!fingerprint.equals(db.queryForObject("SELECT request_fingerprint FROM activity_order WHERE id=?",String.class,order.id())))throw ApiException.conflict("IDEMPOTENCY_CONFLICT","请求标识已用于其他活动");
        return order;
      }
      var a=activities.lock(activityId);activities.enrollmentOpen(a);
      var participants=activities.validatedParticipants(input,a);
      legal.requireCurrent(input.privacyVersion(),input.termsVersion());
      activities.requireRegistrationContact(user);
      if(!a.usesActivityOrders())throw ApiException.conflict("FREE_REGISTRATION_REQUIRED","免费活动请使用报名入口");
      var optionIds = participants.stream().map(Models.ParticipantInput::priceOptionId).toList();
      var selected = selectedPrices(a, participants.size(), optionIds);
      verifySelectedPrices(selected, quote);
      verifyEarlyBirdQuote(a,quote);
      Order active=activeForActivity(activityId,user);
      if (append) {
        if (active != null && active.status().equals("PENDING_PAYMENT"))
          throw ApiException.conflict("ACTIVITY_ORDER_PENDING", "请先支付或取消待付款订单，再增加报名");
        if (active == null || !Set.of("PAID","CONFIRMED_FREE").contains(active.status()))
          throw ApiException.conflict("APPEND_REQUIRES_REGISTRATION", "暂无已确认报名，请从活动详情报名");
        activities.rejectRepeatParticipants(participants, """
            SELECT p.participant_name,p.id_number,p.phone FROM activity_order_roster p
            JOIN activity_order o ON o.id=p.order_id WHERE o.activity_id=? AND o.user_id=?
              AND o.status IN ('PAID','CONFIRMED_FREE','REFUND_PENDING')
            """,activityId,user);
      } else if (active != null || activities.own(activityId,user)!=null) {
        throw ApiException.conflict("ALREADY_REGISTERED","已有有效报名或待付款订单");
      }
      if(participants.size()>a.capacity()-a.registeredCount())throw ApiException.conflict("ACTIVITY_FULL","活动剩余名额不足");
      if(a.identityRequired())identity.requireReady();
      int total,original;
      try{total=quote.total();original=quote.originalTotal();if(total>100000000||original>100000000)throw new ArithmeticException();}
      catch(ArithmeticException e){throw new ApiException(400,"ORDER_AMOUNT_TOO_LARGE","报名总金额超出支持范围");}
      if(total>0)pay.requireConfigured();
      String id=UUID.randomUUID().toString(),no="A"+UUID.randomUUID().toString().replace("-","").substring(0,31);
      OffsetDateTime expiry=OffsetDateTime.now().plusMinutes(15);
      if(a.registrationDeadline().isBefore(expiry))expiry=a.registrationDeadline();
      String quoteJson;
      try{quoteJson=json.writeValueAsString(quote);}catch(Exception e){throw new IllegalArgumentException(e);}
      int earlyBirdParticipants=quote.earlyBird()==null?0:quote.earlyBird().eligibleParticipants();
      db.update("INSERT INTO activity_order(id,order_no,activity_id,activity_title,user_id,request_key,status,party_size,original_total_cents,total_cents,quote_json,expires_at,request_fingerprint,early_bird_participants) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          id,no,a.id(),a.title(),user,key,total==0?"CONFIRMED_FREE":"PENDING_PAYMENT",participants.size(),original,total,quoteJson,expiry,fingerprint,earlyBirdParticipants);
      for(int i=0;i<participants.size();i++) {
        var p=participants.get(i);
        db.update("""
            INSERT INTO activity_order_participant(id,order_id,participant_name,id_number,phone,position,
                boarding_point,price_option_name) VALUES(?,?,?,?,?,?,?,?)
            """, UUID.randomUUID().toString(), id, p.participantName(), identity.encrypt(p.idNumber()),
            p.phone(), i, p.boardingPoint(), selected.get(i).name());
      }
      db.update("UPDATE activity SET registered_count=registered_count+?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",participants.size(),activityId);
      legal.accept(user,input.privacyVersion(),input.termsVersion(),"REGISTRATION");
      activities.audit(user,id,"ACTIVITY_ORDER_CREATE");return get(id,user);
    });
  }

  private void verifySelectedPrices(List<ActivityPriceOption> selected, Quote quote) {
    var expected = new HashMap<ActivityPriceOption, Integer>();
    var quoted = new HashMap<ActivityPriceOption, Integer>();
    for (var option : selected) expected.merge(option, 1, Integer::sum);
    for (var line : quote.lines()) {
      var option = new ActivityPriceOption(line.priceOptionId(), line.priceOptionName(), line.unitPriceCents());
      quoted.merge(option, line.quantity(), Math::addExact);
    }
    if (!expected.equals(quoted))
      throw ApiException.conflict("ACTIVITY_PRICE_CHANGED", "活动价格已更新，请重新确认");
  }
  public ShopModels.PaymentRequest prepay(String id,String user) {
    tx.executeWithoutResult(s->{var o=lock(id,user);requirePayable(o);
      pay.requireConfigured();
      payerOpenId(user);
      if(o.paymentAttempted()&&!sameGateway(paymentAttempt(id)))
        throw ApiException.conflict("PAYMENT_UNCERTAIN","原支付渠道待核对，名额继续保留");
      db.update("UPDATE activity_order SET payment_attempted=TRUE,payment_attempted_at=clock_timestamp(),payment_merchant_id=?,payment_app_id=?,payment_not_found_at=NULL WHERE id=?",pay.merchantId(),pay.appId(),id);
    });
    // The intent is committed before the gateway call. The same order number is used
    // on retries, and the activity/order locks prevent concurrent local closure.
    return tx.execute(s->{var o=lock(id,user);var expiry=requirePayable(o);
      var payment=pay.prepay(o.orderNo(),o.totalCents(),expiry,payerOpenId(user),"Wildboy 活动报名 "+o.orderNo(),"activity-notify");
      markGatewaySeen(id);
      return payment;
    });
  }
  private OffsetDateTime requirePayable(Order order) {
    if(!order.status().equals("PENDING_PAYMENT"))throw ApiException.conflict("ORDER_NOT_PENDING","订单无须付款");
    var activity=activities.get(order.activityId(),true);
    activities.enrollmentOpen(activity);
    var expiry=order.expiresAt().isBefore(activity.registrationDeadline())?order.expiresAt():activity.registrationDeadline();
    // JSAPI extends deadlines shorter than one minute; never let it extend ours.
    if(!expiry.isAfter(OffsetDateTime.now().plusMinutes(1)))
      throw ApiException.conflict("ORDER_EXPIRED","付款时间不足，请关闭订单后重新报名");
    return expiry;
  }
  private String payerOpenId(String user) {
    String external=db.queryForObject("SELECT external_id FROM app_user WHERE id=? AND deleted_at IS NULL",String.class,user);
    if(external==null||!external.startsWith("wechat:")||external.length()=="wechat:".length())
      throw ApiException.conflict("WECHAT_IDENTITY_REQUIRED","请使用真实微信账号登录后支付");
    return external.substring("wechat:".length());
  }
  private PaymentAttempt paymentAttempt(String id) {
    return db.queryForObject("SELECT payment_attempted_at,payment_merchant_id,payment_app_id,payment_not_found_at,payment_gateway_seen FROM activity_order WHERE id=?",
        (r,n)->new PaymentAttempt(r.getObject(1,OffsetDateTime.class),r.getString(2),r.getString(3),r.getObject(4,OffsetDateTime.class),r.getBoolean(5)),id);
  }
  private boolean sameGateway(PaymentAttempt attempt) {
    return attempt.merchantId()!=null&&attempt.appId()!=null&&pay.enabled()
        &&attempt.merchantId().equals(pay.merchantId())&&attempt.appId().equals(pay.appId());
  }
  private void markGatewaySeen(String id) {
    db.update("UPDATE activity_order SET payment_gateway_seen=TRUE,payment_not_found_at=NULL WHERE id=?",id);
  }
  private boolean confirmGatewayAbsence(Order order) {
    var attempt=paymentAttempt(order.id());
    var now=OffsetDateTime.now();
    if(attempt.gatewaySeen()||!sameGateway(attempt)||attempt.attemptedAt()==null
        ||now.isBefore(order.expiresAt().plusSeconds(ABSENCE_CONFIRMATION_SECONDS))
        ||now.isBefore(attempt.attemptedAt().plusSeconds(2*ABSENCE_CONFIRMATION_SECONDS)))return false;
    if(attempt.notFoundAt()!=null)
      return !now.isBefore(attempt.notFoundAt().plusSeconds(ABSENCE_CONFIRMATION_SECONDS));
    db.update("UPDATE activity_order SET payment_not_found_at=? WHERE id=?",now,order.id());
    return false;
  }
  private void validatePayment(Order o,Transaction t) {
    String external=db.queryForObject(AuthService.ORDER_PAYER_SQL,String.class,o.userId());
    if(!pay.enabled()||t==null||t.getTradeType()!=Transaction.TradeTypeEnum.JSAPI||t.getPayer()==null
        ||external==null||!external.startsWith("wechat:")||!Objects.equals(t.getPayer().getOpenid(),external.substring("wechat:".length()))
        ||!Objects.equals(o.orderNo(),t.getOutTradeNo())||!Objects.equals(pay.appId(),t.getAppid())
        ||!Objects.equals(pay.merchantId(),t.getMchid())||t.getAmount()==null
        ||!Objects.equals(t.getAmount().getTotal(),o.totalCents())||!"CNY".equals(t.getAmount().getCurrency())
        ||t.getTransactionId()==null||t.getTransactionId().isBlank()||t.getTransactionId().length()>64)
      throw new ApiException(400,"PAYMENT_MISMATCH","活动支付信息不匹配");
  }
  public void completePayment(Transaction t) {
    if(t==null||t.getTradeState()!=Transaction.TradeStateEnum.SUCCESS)throw new ApiException(400,"INVALID_PAYMENT","付款结果无效");
    tx.executeWithoutResult(s->{
      var ids=db.queryForList("SELECT id FROM activity_order WHERE order_no=?",String.class,t.getOutTradeNo());
      if(ids.isEmpty())throw ApiException.notFound();var o=lock(ids.getFirst(),null);validatePayment(o,t);
      if(Set.of("PAID","REFUND_PENDING","REFUNDED").contains(o.status())) {
        if(!Objects.equals(o.paymentTransactionId(),t.getTransactionId()))throw ApiException.conflict("PAYMENT_CONFLICT","支付交易不匹配");
        return;
      }
      if(!o.status().equals("PENDING_PAYMENT"))throw ApiException.conflict("PAYMENT_CONFLICT","订单状态异常，需要核对");
      db.update("UPDATE activity_order SET status='PAID',payment_transaction_id=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",t.getTransactionId(),o.id());
      activities.audit(o.userId(),o.id(),"ACTIVITY_ORDER_PAID");
      // 付费报名确认后上报虚拟发货，使用本次已核验的微信交易单号；结果落库供补报。
      String reportId=shippingReports.register("activity",o.id(),o.orderNo(),3);
      shippingReports.submitAfterCommit(reportId);
    });
  }
  public Order cancel(String id,String user) {
    return requireClosedOrPaid(cancelInternal(id,user,user));
  }
  public Order cancelAdmin(String id,String actor) {
    requireAdmin(actor);
    return requireClosedOrPaid(tx.execute(s->{
      var initial=lock(id,null);
      var result=cancelInternal(id,null,actor);
      if(!initial.status().equals("CLOSED")&&!result.status().equals("PENDING_PAYMENT"))
        db.update("UPDATE activity_order SET organizer_cancelled=TRUE WHERE id=?",id);
      return result;
    }));
  }
  private Order requireClosedOrPaid(Order order) {
    if(order.status().equals("PENDING_PAYMENT"))
      throw ApiException.conflict("PAYMENT_UNCERTAIN","付款状态待核对，名额继续保留");
    return order;
  }
  private Order cancelInternal(String id,String user,String actor) {
    return tx.execute(s->{var o=lock(id,user);
      if(o.status().equals("CLOSED"))return o;
      if(o.status().equals("CONFIRMED_FREE")) {
        if(!activities.get(o.activityId(),true).startAt().isAfter(OffsetDateTime.now()))throw ApiException.conflict("ACTIVITY_STARTED","活动已开始，请联系客服");
        db.update("UPDATE activity_order SET status='CLOSED',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",id);release(o);activities.audit(actor,id,"ACTIVITY_ZERO_CANCEL");return get(id,user);
      }
      if(!o.status().equals("PENDING_PAYMENT"))throw ApiException.conflict("REFUND_REQUIRED","已付款订单请申请退款");
      if(o.paymentAttempted()) {
        try {
          var remote=pay.queryOrder(o.orderNo());
          requireMatchingQuery(o,remote);
          if(remote.getTradeState()==Transaction.TradeStateEnum.SUCCESS){completePayment(remote);return get(id,user);}
          markGatewaySeen(id);
          if(remote.getTradeState()!=Transaction.TradeStateEnum.CLOSED) {
            try{pay.closeOrder(o.orderNo());}catch(ApiException e){return o;}
          }
        } catch(WechatPayService.OrderNotFound e) {
          if(!confirmGatewayAbsence(o))return o;
        }
      }
      db.update("UPDATE activity_order SET status='CLOSED',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",id);
      release(o);activities.audit(actor,id,"ACTIVITY_ORDER_CLOSE");return get(id,user);
    });
  }
  public Map<String,Object> refundStatus(String id,String user) {
    get(id,user);var rows=db.queryForList("SELECT * FROM activity_order_refund WHERE order_id=? AND is_current=TRUE",id);
    return rows.isEmpty()?Map.of():rows.getFirst();
  }
  public Map<String,Object> refund(String id,String user,String reason) {
    return requestRefund(id,user,reason,user);
  }
  private void requireAdmin(String actor) {
    if(actor==null||!Boolean.TRUE.equals(db.queryForObject("SELECT EXISTS(SELECT 1 FROM app_user WHERE id=? AND role='ADMIN')",Boolean.class,actor)))
      throw new ApiException(403,"FORBIDDEN","无操作权限");
  }
  public Map<String,Object> adminRefund(String id,String actor,String reason) {
    requireAdmin(actor);
    return tx.execute(s->{
      var initial=lock(id,null);
      var result=requestRefund(id,null,reason,actor);
      if(Set.of("PAID","REFUND_PENDING").contains(initial.status()))db.update("UPDATE activity_order SET organizer_cancelled=TRUE WHERE id=?",id);
      return result;
    });
  }
  private Map<String,Object> requestRefund(String id,String user,String reason,String actor) {
    if(reason==null||reason.isBlank()||reason.length()>200)throw new ApiException(400,"INVALID_REFUND_REASON","请填写退款原因");
    return tx.execute(s->{var o=lock(id,user);
      var existing=db.queryForList("SELECT * FROM activity_order_refund WHERE order_id=? AND is_current=TRUE",id);
      if(!existing.isEmpty()&&!Set.of("REJECTED","CLOSED").contains(existing.getFirst().get("status")))return existing.getFirst();
      if(!o.status().equals("PAID"))throw ApiException.conflict("REFUND_NOT_ELIGIBLE","当前订单无法申请退款");
      if(!activities.get(o.activityId(),true).startAt().isAfter(OffsetDateTime.now()))throw ApiException.conflict("ACTIVITY_STARTED","活动已开始，请联系客服");
      if(o.paymentTransactionId()==null)throw ApiException.conflict("PAYMENT_UNCERTAIN","支付信息待核对");
      db.update("UPDATE activity_order_refund SET is_current=FALSE WHERE order_id=? AND is_current=TRUE",id);
      String refundId=UUID.randomUUID().toString();
      db.update("INSERT INTO activity_order_refund(id,order_id,out_refund_no,amount_cents,reason,status) VALUES(?,?,?,?,?,'REQUESTED')",refundId,id,UUID.randomUUID().toString().replace("-",""),o.totalCents(),reason.strip());
      db.update("UPDATE activity_order SET status='REFUND_PENDING',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",id);
      activities.audit(actor,id,"ACTIVITY_REFUND_REQUEST");return db.queryForMap("SELECT * FROM activity_order_refund WHERE id=?",refundId);
    });
  }
  private Map<String,Object> requireCurrentRefund(String orderId,String refundId,long version) {
    var rows=db.queryForList("SELECT * FROM activity_order_refund WHERE order_id=? AND id=? AND is_current=TRUE",orderId,refundId);
    if(rows.isEmpty())throw ApiException.conflict("STALE_REFUND","退款申请已替换，请重新加载当前申请");
    var refund=rows.getFirst();
    if(((Number)refund.get("version")).longValue()!=version)throw ApiException.conflict("STALE_VERSION","退款申请已更新");
    return refund;
  }
  public Map<String,Object> decideRefund(String orderId,String refundId,long version,String actor,boolean approve,String note) {
    if(!approve&&(note==null||note.isBlank()||note.length()>200))throw new ApiException(400,"REFUND_NOTE_REQUIRED","请填写拒绝原因");
    Map<String,Object> refund=tx.execute(s->{var o=lock(orderId,null);
      var r=requireCurrentRefund(orderId,refundId,version);
      if(!o.status().equals("REFUND_PENDING")||!"REQUESTED".equals(r.get("status")))throw ApiException.conflict("REFUND_STATE","退款申请状态已改变");
      if(approve)pay.requireConfigured();
      db.update("UPDATE activity_order_refund SET status=?,decision_note=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",approve?"PROCESSING":"REJECTED",approve?"":note.strip(),refundId);
      if(!approve)db.update("UPDATE activity_order SET status='PAID',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",orderId);
      activities.audit(actor,orderId,approve?"ACTIVITY_REFUND_APPROVE":"ACTIVITY_REFUND_REJECT");return r;
    });
    if(approve) {
      var o=get(orderId,null);
      submitRefund(o,refund);
    }
    return db.queryForMap("SELECT * FROM activity_order_refund WHERE id=?",refundId);
  }
  public Map<String,Object> verifyRefund(String id,String refundId,long version,String actor) {
    var r=tx.execute(s->{lock(id,null);var row=requireCurrentRefund(id,refundId,version);
      if(!Set.of("PROCESSING","UNKNOWN","ABNORMAL").contains(row.get("status")))throw ApiException.conflict("REFUND_STATE","退款状态不支持查单");activities.audit(actor,id,"ACTIVITY_REFUND_VERIFY");return row;});
    String number=(String)r.get("out_refund_no");
    try{applyExpectedRefund(number,pay.queryRefund(number));}catch(ApiException e){unknownRefund(id,number);}
    return db.queryForMap("SELECT * FROM activity_order_refund WHERE id=?",refundId);
  }
  public Map<String,Object> retryRefund(String id,String refundId,long version,String actor) {
    requireAdmin(actor);
    var r=tx.execute(s->{var o=lock(id,null);var row=requireCurrentRefund(id,refundId,version);
      if(!o.status().equals("REFUND_PENDING")||!Set.of("PROCESSING","UNKNOWN").contains(row.get("status")))throw ApiException.conflict("REFUND_STATE","退款状态不支持重试");
      pay.requireConfigured();
      db.update("UPDATE activity_order_refund SET status='PROCESSING',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",refundId);activities.audit(actor,id,"ACTIVITY_REFUND_RETRY");return row;});
    submitRefund(get(id,null),r);
    return db.queryForMap("SELECT * FROM activity_order_refund WHERE id=?",refundId);
  }
  private void submitRefund(Order order,Map<String,Object> refund) {
    String number=(String)refund.get("out_refund_no");
    try{applyExpectedRefund(number,pay.createRefund(order.orderNo(),order.paymentTransactionId(),order.totalCents(),number,order.totalCents(),(String)refund.get("reason"),"activity-refund-notify"));}
    catch(ApiException e){unknownRefund(order.id(),number);}
  }
  private void applyExpectedRefund(String number,RefundModels.GatewayResult result) {
    if(result==null||!number.equals(result.outRefundNo()))
      throw new ApiException(502,"REFUND_QUERY_MISMATCH","退款结果不匹配，请核对原申请");
    applyRefund(result);
  }
  private void unknownRefund(String id,String refundNo) {
    tx.executeWithoutResult(s->{lock(id,null);db.update("UPDATE activity_order_refund SET status='UNKNOWN',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND out_refund_no=? AND is_current=TRUE AND status='PROCESSING'",id,refundNo);});
  }
  public void applyRefund(RefundModels.GatewayResult remote) {
    if(remote==null)throw new ApiException(400,"INVALID_REFUND","退款通知无效");
    tx.executeWithoutResult(s->{
      var found=db.queryForList("SELECT order_id FROM activity_order_refund WHERE out_refund_no=?",String.class,remote.outRefundNo());
      if(found.isEmpty())throw ApiException.notFound();var o=lock(found.getFirst(),null);
      var r=db.queryForMap("SELECT * FROM activity_order_refund WHERE out_refund_no=?",remote.outRefundNo());
      if(!Objects.equals(remote.orderNo(),o.orderNo())||!Objects.equals(remote.transactionId(),o.paymentTransactionId())
          ||remote.total()!=o.totalCents()||remote.refund()!=o.totalCents()||!"CNY".equals(remote.currency())
          ||remote.refundId()==null||remote.refundId().isBlank()||remote.refundId().length()>64
          ||(r.get("gateway_refund_id")!=null&&!Objects.equals(r.get("gateway_refund_id"),remote.refundId()))
          ||remote.status()==null||!Set.of("SUCCESS","PROCESSING","ABNORMAL","CLOSED").contains(remote.status()))
        throw new ApiException(400,"REFUND_MISMATCH","活动退款信息不匹配");
      if("SUCCESS".equals(r.get("status")) || ("CLOSED".equals(r.get("status")) && "CLOSED".equals(remote.status())))return;
      if(!Boolean.TRUE.equals(r.get("is_current")))throw ApiException.conflict("REFUND_STATE","历史退款状态冲突，需要人工核对");
      if(!Set.of("PROCESSING","UNKNOWN","ABNORMAL").contains(r.get("status"))||!o.status().equals("REFUND_PENDING"))throw ApiException.conflict("REFUND_STATE","活动退款状态冲突");
      if("ABNORMAL".equals(r.get("status"))&&"PROCESSING".equals(remote.status()))return;
      if(Objects.equals(r.get("status"),remote.status()) && Objects.equals(r.get("gateway_refund_id"),remote.refundId()))return;
      if(remote.status().equals("SUCCESS")) {
        db.update("UPDATE activity_order SET status='REFUNDED',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",o.id());release(o);
      }
      if(remote.status().equals("CLOSED"))db.update("UPDATE activity_order SET status='PAID',version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",o.id());
      db.update("UPDATE activity_order_refund SET status=?,gateway_refund_id=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND is_current=TRUE",remote.status(),remote.refundId(),o.id());
      activities.audit(o.userId(),o.id(),"ACTIVITY_REFUND_"+remote.status());
    });
  }
  Order activeForActivity(String activityId,String user) {
    var ids=db.queryForList("""
        SELECT id FROM activity_order WHERE activity_id=? AND user_id=?
          AND status IN ('PENDING_PAYMENT','PAID','CONFIRMED_FREE','REFUND_PENDING')
        ORDER BY CASE WHEN status='PENDING_PAYMENT' THEN 0
          WHEN status IN ('PAID','CONFIRMED_FREE') THEN 1 ELSE 2 END, created_at DESC, id LIMIT 1
        """,String.class,activityId,user);
    return ids.isEmpty()?null:get(ids.getFirst(),user);
  }
  public Models.Page<Order> list(String user,int page,int size) {
    return list(user,null,page,size);
  }
  public Models.Page<Order> list(String user,String activityId,int page,int size) {
    return list(user,activityId,null,page,size);
  }
  public Models.Page<Order> list(String user,String activityId,String orderId,int page,int size) {
    return list(user, activityId, orderId, page, size, null, null, null);
  }
  public Models.Page<Order> list(String user, String activityId, String orderId, int page, int size,
      String query, String status, String refundStatus) {
    ActivityService.pageCheck(page,size);String where=" WHERE 1=1";
    var args=new ArrayList<Object>();if(user!=null){where+=" AND user_id=?";args.add(user);}
    if(activityId!=null&&!activityId.isBlank()){where+=" AND activity_id=?";args.add(activityId);}
    if(orderId!=null&&!orderId.isBlank()){where+=" AND id=?";args.add(orderId);}
    if (query != null && !query.isBlank()) {
      where += " AND (strpos(lower(order_no), lower(?)) > 0 OR strpos(lower(activity_title), lower(?)) > 0)";
      args.add(query.strip());
      args.add(query.strip());
    }
    if (status != null && !status.isBlank()) { where += " AND status=?"; args.add(status); }
    if (refundStatus != null && !refundStatus.isBlank()) {
      where += " AND EXISTS (SELECT 1 FROM activity_order_refund r WHERE r.order_id=activity_order.id AND r.is_current AND r.status=?)";
      args.add(refundStatus);
    }
    long total=db.queryForObject("SELECT COUNT(*) FROM activity_order"+where,Long.class,args.toArray());
    args.add(size);args.add(page*size);
    var ids=db.queryForList("SELECT id FROM activity_order"+where+" ORDER BY created_at DESC,id LIMIT ? OFFSET ?",String.class,args.toArray());
    return new Models.Page<>(ids.stream().map(id->get(id,user)).toList(),total,page,size,(long)(page+1)*size<total);
  }
  public Order verifyPayment(String id,String user) {
    return tx.execute(s->{
      var o=lock(id,user);
      if(!o.status().equals("PENDING_PAYMENT")||!o.paymentAttempted())return o;
      try {
        var remote=pay.queryOrder(o.orderNo());
        requireMatchingQuery(o,remote);
        markGatewaySeen(id);
        if(remote.getTradeState()==Transaction.TradeStateEnum.SUCCESS)completePayment(remote);
      } catch(WechatPayService.OrderNotFound e) {
        return o;
      }
      return get(id,user);
    });
  }
  private void requireMatchingQuery(Order o,Transaction remote) {
    if(remote==null||remote.getTradeState()==null||!Objects.equals(remote.getOutTradeNo(),o.orderNo())
        ||!Objects.equals(remote.getAppid(),pay.appId())||!Objects.equals(remote.getMchid(),pay.merchantId())||!pay.enabled())
      throw new ApiException(502,"PAYMENT_QUERY_MISMATCH","支付查询结果不匹配，待核对期间名额继续保留");
  }
  /** Explicit bounded reconciliation. Each failed gateway call leaves its reservation untouched. */
  public Map<String,Integer> closeExpired() {
    var ids=db.queryForList("SELECT id FROM activity_order WHERE status='PENDING_PAYMENT' AND expires_at<=CURRENT_TIMESTAMP AND next_reconcile_at<=CURRENT_TIMESTAMP ORDER BY next_reconcile_at,expires_at,id LIMIT 50",String.class);
    int closed=0,uncertain=0;
    for(String id:ids)try{db.update("UPDATE activity_order SET next_reconcile_at=CURRENT_TIMESTAMP+INTERVAL '5 minutes' WHERE id=?",id);var o=get(id,null);if(cancel(id,o.userId()).status().equals("CLOSED"))closed++;}catch(ApiException e){uncertain++;}
    return Map.of("closed",closed,"pendingReview",uncertain);
  }
  private void release(Order o) {
    db.update("UPDATE activity SET registered_count=registered_count-?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",o.partySize(),o.activityId());
  }
}
