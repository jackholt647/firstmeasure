import { reportExteriorPrices, reportMarketRevision, assertCommercialRevision, reportExpeditingAllowed } from "../commerce/profile.js";
import { z } from "zod";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { readMediaMetadata } from "../platform/storage.js";
import { FirstMeasureError } from "./errors.js";
import { currentExpeditePricing, pricingContext } from "./pricing_config.js";
import { buildReportExpediteOptions } from "./expedite.js";
import { assertExpeditingOpen, orderingClosed as closedAt, orderWorkStart } from "./order_closure.js";
export const EXTERIOR_VIEWS = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"] as const;
export const isCustomerExteriorId = (id:unknown) => /^exteriors_[a-f0-9]{32}$/.test(String(id ?? ""));
// The project types a Full Exterior can be ordered for. A Full Exterior rejected as another type says so and offers
// no reorder as that type (FM-532).
export const fullExteriorOffered = (projectType:unknown) => String(projectType ?? "")==="residential";
export async function requireExteriorAccess(orgId:string, projectType:string) {
  if (!fullExteriorOffered(projectType) || !await isCapabilityEnabled(orgId,"firstmeasure.exteriors")) {
    throw new FirstMeasureError("exteriors_disabled",403,"Full-house reports are not enabled for this property type.");
  }
}
// Standard Full Exterior delivery. The order's deadline is now + this, and a finished
// standard report is held until just before that deadline (buildReportReleaseHoldPlan).
export const EXTERIOR_STANDARD_MINUTES = 12*60;
// The wait estimate spans the last quarter of the standard window (9-12 h), the range
// the order form's expedite bar draws.
export const EXTERIOR_WAIT_RANGE_MINUTES = [EXTERIOR_STANDARD_MINUTES*3/4, EXTERIOR_STANDARD_MINUTES] as const;
// A Full Exterior is one flat price per order that covers every residential structure on the property, up to the
// portal's five residential pins (FM-647). The market (US, Europe) sets the price level only, never per structure.
export const EXTERIOR_MAX_STRUCTURES = 5;
export function exteriorQuote(count=1) {
  const raw=currentExpeditePricing(), now=pricingContext.getStore()?.now ?? new Date();
  const prices=reportExteriorPrices({base:raw.exteriors_base_price,same_day_fee:raw.exteriors_same_day_fee,priority_fee:raw.exteriors_priority_fee});
  const config={exteriors_base_price:prices.base,exteriors_same_day_fee:prices.same_day_fee,exteriors_priority_fee:prices.priority_fee};
  // The quote's revision also names its market (and a USD account's euro rate), so an order or upgrade priced in
  // another market, or at another rate, is refused as "prices changed". The market part is 0 in the US and Canada.
  const revision=(pricingContext.getStore()?.revision ?? 0)+reportMarketRevision()*1000;
  const orderingClosed=closedAt(now); // Otherwise reports are processed 24/7.
  const roof=buildReportExpediteOptions({now}).options[0]!;
  const ratio=Math.max(0,Math.min(1,((roof.estimated_wait_minutes ?? 240)-240)/180));
  return {ordering_closed:orderingClosed,pricing_revision:revision,structure_count:count,base_price:config.exteriors_base_price,
    busy_label:roof.busy_label,estimated_wait_minutes:Math.round(EXTERIOR_WAIT_RANGE_MINUTES[0]+(EXTERIOR_WAIT_RANGE_MINUTES[1]-EXTERIOR_WAIT_RANGE_MINUTES[0])*ratio),
    options:[{key:"exteriors_standard",label:"Standard · 12 hours",minutes:EXTERIOR_STANDARD_MINUTES,fee:0},
      {key:"exteriors_same_day",label:"Under 6 hours",minutes:360,fee:config.exteriors_same_day_fee},
      {key:"exteriors_priority",label:"Under 3 hours",minutes:180,fee:config.exteriors_priority_fee}]
      .filter(o=>o.key==="exteriors_standard" || reportExpeditingAllowed())
      .map(o=>({...o,unit_price:Math.round((config.exteriors_base_price+o.fee)*100)/100,
        amount:Math.round((config.exteriors_base_price+o.fee)*100)/100,
        deadline:new Date((o.key==="exteriors_standard"?orderWorkStart(now):now).getTime()+o.minutes*60000).toISOString()}))};
}
export const EXTERIOR_ORBITAL_VIDEO = "orbital_video";
export const EXTERIOR_VIDEO_MAX_BYTES = 120*1024*1024;
/** Sniffs the container so a renamed file cannot pose as a reference video. */
export function exteriorVideoFormat(bytes:Buffer) {
  if(bytes.length>12 && bytes.toString("ascii",4,8)==="ftyp") return bytes.toString("ascii",8,12)==="qt  " ? {contentType:"video/quicktime",ext:"mov"} : {contentType:"video/mp4",ext:"mp4"};
  if(bytes.length>4 && bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))) return {contentType:"video/webm",ext:"webm"};
  return null;
}
const referenceSchema=z.array(z.object({structure:z.number().int().min(0).max(99),view:z.enum([...EXTERIOR_VIEWS,"additional",EXTERIOR_ORBITAL_VIDEO]),angle:z.enum(EXTERIOR_VIEWS).optional(),kind:z.enum(["image","video"]).optional(),media_id:z.string().min(1).max(160)}).strict()).min(1).max(100);
export async function validateExteriorOrder(orgId:string, body:Record<string,unknown>, count:number) {
  await requireExteriorAccess(orgId,String(body.project_type || "residential"));
  if (!Number.isInteger(count) || count<1 || count>EXTERIOR_MAX_STRUCTURES) throw new FirstMeasureError("invalid_structures",400,`Place a pin on each structure (up to ${EXTERIOR_MAX_STRUCTURES}).`);
  let referenceInput=body.exterior_references;
  if(typeof referenceInput==="string") {try{referenceInput=JSON.parse(referenceInput);}catch{throw new FirstMeasureError("invalid_references",400,"Add a video walkaround or the eight required reference views.");}}
  const parsed=referenceSchema.parse(referenceInput);
  if(new Set(parsed.map(r=>r.media_id)).size!==parsed.length) throw new FirstMeasureError("duplicate_reference",400,"Use a separate photo for each required view.");
  // Each structure is covered by an orbital video, or by exactly one photo of every view.
  for(let structure=0;structure<count;structure++) {
    const own=parsed.filter(r=>r.structure===structure);
    for(const view of EXTERIOR_VIEWS) if(own.filter(r=>r.view===view).length>1) throw new FirstMeasureError("duplicate_reference",400,"Use one primary photo for each view.");
    if(own.some(r=>r.view===EXTERIOR_ORBITAL_VIDEO)) continue;
    if(!EXTERIOR_VIEWS.every(view=>own.some(r=>r.view===view))) throw new FirstMeasureError("missing_reference",400,"Add a video walkaround or all eight reference views for every structure.");
  }
  const references:Array<(typeof parsed)[number]&{kind:"image"|"video"}>=[];
  for(const ref of parsed){
    if(ref.structure>=count) throw new FirstMeasureError("invalid_reference",400,"Reference structure is not in this order.");
    const media=await readMediaMetadata(orgId,ref.media_id);
    if((media.metadata as any)?.source!=="exteriors_order_reference") throw new FirstMeasureError("invalid_reference",400,"Upload this reference through the full-house order form.");
    // The stored upload, never the client, decides whether a reference is a video.
    const kind=(media.metadata as any)?.reference_kind==="video" ? "video" : "image";
    if(ref.view===EXTERIOR_ORBITAL_VIDEO && kind!=="video") throw new FirstMeasureError("invalid_reference",400,"The video walkaround must be a video file.");
    if(ref.view!==EXTERIOR_ORBITAL_VIDEO && ref.view!=="additional" && kind!=="image") throw new FirstMeasureError("invalid_reference",400,"Each required view must be a photo.");
    references.push({...ref,kind});
  }
  const quote=exteriorQuote(count);
  assertCommercialRevision(body);
  if(Number(body.report_pricing_revision)!==quote.pricing_revision) throw new FirstMeasureError("pricing_changed",409,"Prices changed. Refresh the delivery options before ordering.");
  const option=quote.options.find(o=>o.key===body.report_expedite_option);
  if(quote.ordering_closed && option && option.key!=="exteriors_standard") assertExpeditingOpen();
  if(!option) throw new FirstMeasureError("invalid_delivery",400,"Choose a full-house delivery option.");
  return {quote,option,references};
}
