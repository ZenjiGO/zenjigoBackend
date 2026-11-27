const s=require('../services/driver.service'); const ride=require('../services/ride.service'); const {ok}=require('../utils/response'); const asyncHandler=require('../utils/asyncHandler'); const db=require('../config/db'); const finance=require('../services/driver_finance.service');
exports.register=asyncHandler(async(req,res)=>ok(res,await s.register(req.body,req.files),'Application submitted',201));
exports.applicationStatus=asyncHandler(async(req,res)=>ok(res,await s.applicationStatus(req.params.driverId,req.user)));

exports.profile=asyncHandler(async(req,res)=>ok(res,await s.profile(req.user.sub)));
exports.documents=asyncHandler(async(req,res)=>ok(res,await s.documents(req.user.sub)));
exports.online=asyncHandler(async(req,res)=>{
 if(req.body.online) await finance.assertUsable(req.user.sub,'go online');
 ok(res,await s.setOnline(req.user.sub,req.body.online),'Availability updated');
});
exports.location=asyncHandler(async(req,res)=>ok(res,await s.location(req.user.sub,req.body)));
exports.earnings=asyncHandler(async(req,res)=>ok(res,await s.earnings(req.user.sub,req.query.from,req.query.to)));
exports.payouts=asyncHandler(async(req,res)=>ok(res,await s.payouts(req.user.sub)));
exports.payout=asyncHandler(async(req,res)=>ok(res,await s.payout(req.user.sub,req.body),'Payout requested',201));
exports.requests=asyncHandler(async(req,res)=>{
 const f=await finance.getStatus(req.user.sub);
 const me=await db.query('SELECT current_lat,current_lng FROM driver_profiles WHERE user_id=?',[req.user.sub]);
 const radiusKm=Number(process.env.DISPATCH_RADIUS_KM||8);
 const hasPos=me.length&&me[0].current_lat!=null&&me[0].current_lng!=null;
 const deg=radiusKm/111;
 const params=[req.user.sub,req.user.sub];
 let geo='';
 if(hasPos){ geo=' AND r.pickup_lat BETWEEN ? AND ? AND r.pickup_lng BETWEEN ? AND ?'; const la=Number(me[0].current_lat),ln=Number(me[0].current_lng); params.push(la-deg,la+deg,ln-deg,ln+deg); }
 const rows=await db.query(`SELECT r.id,r.ride_code,r.ride_type,r.pickup_address,r.destination_address,r.pickup_lat,r.pickup_lng,r.destination_lat,r.destination_lng,r.estimated_fare,r.estimated_distance_km,r.estimated_duration_min,r.created_at FROM rides r WHERE r.status='searching' AND COALESCE(r.searching_since,r.created_at)>=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 10 MINUTE) AND r.ride_type IN (SELECT type FROM vehicles WHERE driver_id=? AND status='active') AND NOT EXISTS (SELECT 1 FROM ride_events x WHERE x.ride_id=r.id AND x.event_type='driver_released' AND x.actor_id=?)${geo} ORDER BY r.created_at DESC LIMIT 30`,params);
 if(f.blocked || f.grossSinceSettlement>=finance.THRESHOLD){
   return ok(res,{restricted:true,settlementRequired:true,commissionOwed:f.commissionOwed,threshold:finance.THRESHOLD,requests:rows.map(r=>({id:r.id,ride_code:r.ride_code,ride_type:r.ride_type,pickup_lat:r.pickup_lat,pickup_lng:r.pickup_lng,estimated_distance_km:r.estimated_distance_km,created_at:r.created_at,masked:true}))});
 }
 ok(res,{restricted:false,settlementRequired:false,requests:rows});
});
exports.demandZones=asyncHandler(async(req,res)=>{
 let {lat,lng}=req.query;
 if(lat==null||lng==null){ const me=await db.query('SELECT current_lat,current_lng FROM driver_profiles WHERE user_id=?',[req.user.sub]); if(me.length){lat=me[0].current_lat;lng=me[0].current_lng;} }
 ok(res,await require('../services/driver.demand.service').demandZones({lat,lng,radiusKm:req.query.radiusKm}));
});
exports.accept=asyncHandler(async(req,res)=>ok(res,await ride.accept(req.user.sub,req.params.id),'Ride accepted'));
exports.status=asyncHandler(async(req,res)=>ok(res,await ride.setStatus(req.user.sub,req.params.id,req.body.status,{otp:req.body.otp,reason:req.body.reason}),'Ride status updated'));
exports.activeRide=asyncHandler(async(req,res)=>ok(res,{ride:await require('../services/ride.lifecycle.service').getActiveRide(req.user.sub,'driver')}));
exports.getRide=asyncHandler(async(req,res)=>ok(res,await ride.getById(req.params.id,req.user.sub)));
exports.reachedDestination=asyncHandler(async(req,res)=>ok(res,await ride.reachedDestination(req.user.sub,req.params.id),'Destination reached'));
exports.collectCash=asyncHandler(async(req,res)=>ok(res,await ride.collectCash(req.user.sub,req.params.id),'Cash received'));
exports.history=asyncHandler(async(req,res)=>ok(res,await ride.listForUser(req.user.sub,'driver',req.query.limit)));

exports.finance=asyncHandler(async(req,res)=>ok(res,await finance.getStatus(req.user.sub)));
// Starts a mobile-money charge for the commission owed. The settlement only becomes
// "paid" after the provider's signed webhook confirms it — drivers cannot mark it paid.
exports.settlement=asyncHandler(async(req,res)=>{
  const r=await finance.initiateSettlementPayment(req.user.sub,{paymentMethodId:req.body.paymentMethodId||null,phone:req.body.phone||null});
  ok(res,r,r.status==='already_settled'?'Nothing to settle':'Settlement payment started',r.status==='already_settled'?200:201);
});
exports.listSettlements=asyncHandler(async(req,res)=>ok(res,await finance.listSettlements(req.user.sub,req.query.limit)));
exports.getSettlement=asyncHandler(async(req,res)=>ok(res,await finance.getOwnSettlement(req.user.sub,req.params.id)));

exports.autopay=asyncHandler(async(req,res)=>{ const result=await finance.configureAutopay(req.user.sub,Boolean(req.body.enabled),req.body.provider,req.body.providerToken,req.body.metadata||{}); if(req.body.enabled){ const auto=await finance.tryAutopay(req.user.sub); return ok(res,{finance:result,autopayAttempt:auto},'Autopay updated'); } ok(res,result,'Autopay updated'); });
exports.paymentMethods=asyncHandler(async(req,res)=>ok(res,await db.query('SELECT id,provider,token,masked_account,phone,is_autopay_default,is_default,active,created_at FROM driver_payment_methods WHERE driver_id=? AND active=1 ORDER BY id DESC',[req.user.sub])));
exports.addPaymentMethod=asyncHandler(async(req,res)=>ok(res,await finance.addPaymentMethod(req.user.sub,req.body),'Payment method added',201));
exports.removePaymentMethod=asyncHandler(async(req,res)=>{await db.query('UPDATE driver_payment_methods SET active=0,is_autopay_default=0 WHERE id=? AND driver_id=?',[req.params.id,req.user.sub]);ok(res,null,'Payment method removed');});

exports.reviews=asyncHandler(async(req,res)=>ok(res,await s.reviews(req.user.sub)));
exports.listChangeRequests=asyncHandler(async(req,res)=>ok(res,await s.listChangeRequests(req.user.sub)));
exports.requestProfileChange=asyncHandler(async(req,res)=>ok(res,await s.requestProfileChange(req.user.sub,req.body),'Change request submitted',201));
exports.requestVehicleChange=asyncHandler(async(req,res)=>ok(res,await s.requestVehicleChange(req.user.sub,req.body),'Change request submitted',201));
exports.requestDocumentUpdate=asyncHandler(async(req,res)=>ok(res,await s.requestDocumentUpdate(req.user.sub,req.body,req.files),'Document update request submitted',201));
exports.updateProfilePhoto=asyncHandler(async(req,res)=>ok(res,await s.updateProfilePhoto(req.user.sub,req.file),'Profile photo updated'));
exports.removeProfilePhoto=asyncHandler(async(req,res)=>ok(res,await s.removeProfilePhoto(req.user.sub),'Profile photo removed'));

exports.bootstrapSession=asyncHandler(async(req,res)=>ok(res,await s.bootstrapSession(req.body),'Session ready'));

// Phone change: the new number must be verified by SMS before the admin-reviewed request is created.
exports.sendPhoneChangeOtp=asyncHandler(async(req,res)=>ok(res,await require('../services/auth.service').sendPhoneChangeOtp({userId:req.user.sub,role:'driver',phone:req.body.phone}),'Verification code sent by SMS'));
exports.verifyPhoneChangeOtp=asyncHandler(async(req,res)=>{
  const r=await require('../services/auth.service').verifyPhoneChangeOtp({userId:req.user.sub,role:'driver',phone:req.body.phone,code:req.body.code});
  // The proof stays valid for 24h, so the change request below needs no second code.
  const reqRow=await s.requestProfileChange(req.user.sub,{field:'phone',newValue:r.phone,reason:'Phone number verified by SMS'});
  ok(res,{phone:r.phone,verified:true,request:reqRow},'Phone verified. Your change request was sent for approval.',201);
});
