import { canonicalHash, newId } from "@/lib/crypto/hash";
import { DomainError } from "@/lib/types/domain";

export const CURRENCY_EXPONENTS = { USD: 2, INR: 2, VND: 0, PHP: 2, JPY: 0, KWD: 3, EUR: 2, GBP: 2 } as const;
export type Currency = keyof typeof CURRENCY_EXPONENTS;
export type AuditRole = "BUYER" | "REVIEWER" | "VENDOR" | "ADMIN";
export interface AuditActor { id: string; organisationId: string; role: AuditRole }
export interface FxRate { id: string; from: Currency; to: Currency; numerator: string; denominator: string; source: string; at: string; approvedBy: string }
export interface AuditVendor { id: string; name: string; country: string }
export interface AuditAssignment { id: string; contractId: string; vendorId: string; sourceId: string; billingScope: string; independentRepeat: boolean; approved: boolean; quantity: number; unitPriceMinor: number; currency: Currency }
export interface AuditDeliverable { id: string; assignmentId: string; content: string; verdict: "ACCEPTED" | "REJECTED" | "REVIEW_REQUIRED"; evidenceHash: string }
export interface InvoiceLine { id: string; assignmentId: string; quantity: number; unitPriceMinor: number; discountMinor: number; taxMinor: number; feeMinor: number; totalMinor: number; deliverableIds: string[] }
export interface AuditInvoice { id: string; vendorId: string; contractId: string; number: string; date: string; currency: Currency; lines: InvoiceLine[]; totalMinor: number; originalHash: string }
export interface HistoricalPayment { id: string; reference: string; vendorId: string; assignmentId: string; currency: Currency; amountMinor: number; paidAt: string; provenance: string; reconciled: boolean }
export type FindingRule = "EXACT_CONTENT_DUPLICATE" | "DUPLICATE_WORK_IDENTITY" | "CROSS_CONTRACT_BILLING" | "CROSS_VENDOR_BILLING" | "PREVIOUSLY_PAID" | "DUPLICATE_INVOICE" | "REPEATED_LINE" | "RATE_MISMATCH" | "QUANTITY_MISMATCH" | "UNAPPROVED_WORK" | "UNKNOWN_ASSIGNMENT" | "CONTENT_SIMILARITY" | "CURRENCY_MISMATCH" | "UNEXPECTED_FEES" | "PAYMENT_REFERENCE_MISMATCH" | "VENDOR_PATTERN" | "INCORRECT_WORK" | "UNVERIFIED_WORK";
export interface Finding { id: string; rule: FindingRule; ruleVersion: 1; invoiceId: string; lineId: string; vendorId: string; contractId: string; evidence: string[]; severity: "LOW" | "MEDIUM" | "HIGH"; exposureMinor: number; currency: Currency; status: "OPEN" | "CONFIRMED" | "FALSE_POSITIVE" | "DISPUTED"; reviewerId?: string; reason?: string; resolvedAt?: string }
export interface AdjustmentAllocation { id: string; lineId: string; findingIds: string[]; amountMinor: number; currency: Currency; coverage: "ENTIRE_LINE" | "EXCESS_RATE" | "PAID_PORTION" | "FEES" }
export interface AuditLedgerEvent { sequence: number; actorId: string; type: string; at: string; payload: unknown; previousHash: string; hash: string }
export interface AuditCase {
  id: string; organisationId: string; title: string; reportingCurrency: Currency; status: "DRAFT" | "INGESTING" | "ANALYSING" | "REVIEW_REQUIRED" | "APPROVED" | "SETTLEMENT_PENDING" | "RECONCILED" | "CLOSED" | "CANCELLED" | "FAILED_ANALYSIS" | "RECONCILIATION_EXCEPTION";
  vendors: AuditVendor[]; assignments: AuditAssignment[]; deliverables: AuditDeliverable[]; invoices: AuditInvoice[]; payments: HistoricalPayment[]; rates: FxRate[]; findings: Finding[]; allocations: AdjustmentAllocation[]; ledger: AuditLedgerEvent[]; approvedSnapshotHash?: string; approvedBy?: string; approvedAt?: string; settledMinor: number;
}
function error(message: string): never { throw new DomainError("AUDIT_VALIDATION", 400, message); }
export function integer(value: number, name = "Amount"): number { if (!Number.isSafeInteger(value) || value < 0) error(`${name} must be a non-negative safe integer.`); return value; }
export function currency(value: string): Currency { if (!Object.hasOwn(CURRENCY_EXPONENTS,value)) error(`Unsupported currency: ${value}`); return value as Currency; }
function safe(value: bigint): number { if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(0)) error("Financial calculation exceeds supported range."); return Number(value); }
export function convertMinor(amount: number, from: Currency, to: Currency, rates: FxRate[]): number {
  integer(amount);currency(from);currency(to);if(from===to)return amount;
  const rate=rates.find(r=>r.from===from&&r.to===to);if(!rate)error(`An authorised ${from}/${to} exchange rate is required.`);
  if(!/^\d+$/.test(rate.numerator)||!/^\d+$/.test(rate.denominator)||!rate.source||!rate.approvedBy||!Number.isFinite(Date.parse(rate.at)))error("Invalid authorised exchange-rate snapshot.");
  const n=BigInt(rate.numerator),d=BigInt(rate.denominator);if(n<=BigInt(0)||d<=BigInt(0))error("Exchange rate must be positive.");
  const numerator=BigInt(amount)*n*BigInt(10)**BigInt(CURRENCY_EXPONENTS[to]);const denominator=d*BigInt(10)**BigInt(CURRENCY_EXPONENTS[from]);
  return safe((numerator+denominator/BigInt(2))/denominator);
}
export function lineTotal(line: InvoiceLine): number { integer(line.quantity,"Quantity");integer(line.unitPriceMinor);integer(line.discountMinor);integer(line.taxMinor);integer(line.feeMinor);const total=BigInt(line.quantity)*BigInt(line.unitPriceMinor)-BigInt(line.discountMinor)+BigInt(line.taxMinor)+BigInt(line.feeMinor);return safe(total); }
export function assertAuditAccess(a: AuditCase, actor: AuditActor, roles: AuditRole[] = ["BUYER","REVIEWER"]) { if(a.organisationId!==actor.organisationId||!roles.includes(actor.role))throw new DomainError("AUDIT_FORBIDDEN",403,"Audit case is outside your authorised organisation or role."); }
export function appendAuditEvidence(a: AuditCase,actorId: string,type: string,payload: unknown) { const event={sequence:a.ledger.length+1,actorId,type,at:new Date().toISOString(),payload,previousHash:a.ledger.at(-1)?.hash??"GENESIS"};a.ledger.push({...event,hash:canonicalHash(event)}); }
export function validateAudit(a: AuditCase) {
  currency(a.reportingCurrency);const ids=new Set<string>();const unique=(id:string)=>{if(!id||ids.has(id))error("Entity identities must be nonempty and unique.");ids.add(id);};
  for(const vendor of a.vendors){unique(vendor.id);if(!vendor.name||!vendor.country)error("Vendor name and country are required.");}
  for(const assignment of a.assignments){unique(assignment.id);currency(assignment.currency);integer(assignment.quantity);integer(assignment.unitPriceMinor);if(!assignment.billingScope||!assignment.sourceId||!assignment.contractId||!a.vendors.some(v=>v.id===assignment.vendorId))error("Invalid work assignment.");}
  for(const d of a.deliverables){unique(d.id);if(canonicalHash({assignmentId:d.assignmentId,content:d.content,verdict:d.verdict})!==d.evidenceHash)error("Deliverable integrity mismatch.");}
  for(const inv of a.invoices){unique(inv.id);currency(inv.currency);if(!inv.number||!inv.originalHash||!a.vendors.some(v=>v.id===inv.vendorId))error("Invoice vendor, number and document hash are required.");let sum=BigInt(0);for(const line of inv.lines){unique(line.id);if(lineTotal(line)!==line.totalMinor)error("Invoice line arithmetic mismatch.");if(line.quantity<1)error("Invoice quantity must be positive.");sum+=BigInt(line.totalMinor);}if(safe(sum)!==inv.totalMinor)error("Invoice arithmetic mismatch.");}
  for(const p of a.payments){unique(p.id);integer(p.amountMinor);currency(p.currency);if(!p.provenance||!p.reference)error("Historical payment provenance and reference are required.");}
  let previous="GENESIS";for(const {hash,...e} of a.ledger){if(e.previousHash!==previous||canonicalHash(e)!==hash)error("Audit ledger integrity mismatch.");previous=hash;}
}
export function createAuditCase(organisationId:string,title:string,reportingCurrency:Currency="USD"):AuditCase { if(!organisationId||!title.trim())error("Organisation and title are required.");return {id:newId("audit"),organisationId,title,reportingCurrency,status:"DRAFT",vendors:[],assignments:[],deliverables:[],invoices:[],payments:[],rates:[],findings:[],allocations:[],ledger:[],settledMinor:0}; }
const fullRules=new Set<FindingRule>(["DUPLICATE_WORK_IDENTITY","CROSS_CONTRACT_BILLING","CROSS_VENDOR_BILLING","DUPLICATE_INVOICE","REPEATED_LINE","UNAPPROVED_WORK","UNKNOWN_ASSIGNMENT","INCORRECT_WORK"]);
export function analyseAudit(a:AuditCase,actor:AuditActor) {
  assertAuditAccess(a,actor);if(!["DRAFT","INGESTING","REVIEW_REQUIRED","FAILED_ANALYSIS"].includes(a.status))error("Approved audit evidence cannot be analysed again.");validateAudit(a);if(a.findings.some(f=>f.status!=="OPEN"))error("Reviewed findings require a new audit revision.");
  const findings:Finding[]=[];const work=new Map<string,{invoice:AuditInvoice;line:InvoiceLine;assignment:AuditAssignment}>();const content=new Map<string,{invoice:AuditInvoice;assignment:AuditAssignment}>();const invoiceKeys=new Set<string>();const lineKeys=new Set<string>();
  const add=(rule:FindingRule,inv:AuditInvoice,line:InvoiceLine,exposure:number,evidence:string[],severity:Finding["severity"]="HIGH")=>{findings.push({id:"finding_"+canonicalHash({audit:a.id,rule,line:line.id}).slice(0,24),rule,ruleVersion:1,invoiceId:inv.id,lineId:line.id,vendorId:inv.vendorId,contractId:inv.contractId,evidence,severity,exposureMinor:Math.min(integer(exposure),line.totalMinor),currency:inv.currency,status:"OPEN"});};
  for(const inv of a.invoices){const invoiceKey=`${inv.vendorId}:${inv.number}`;const duplicateInvoice=invoiceKeys.has(invoiceKey);invoiceKeys.add(invoiceKey);
    for(const line of inv.lines){const assignment=a.assignments.find(x=>x.id===line.assignmentId);if(duplicateInvoice)add("DUPLICATE_INVOICE",inv,line,line.totalMinor,[invoiceKey]);const lk=`${inv.id}:${line.assignmentId}:${line.quantity}:${line.unitPriceMinor}`;if(lineKeys.has(lk))add("REPEATED_LINE",inv,line,line.totalMinor,[lk]);lineKeys.add(lk);
      if(!assignment){add("UNKNOWN_ASSIGNMENT",inv,line,line.totalMinor,[line.assignmentId]);continue;}
      if(assignment.vendorId!==inv.vendorId||assignment.contractId!==inv.contractId||!assignment.approved)add("UNAPPROVED_WORK",inv,line,line.totalMinor,[assignment.id]);
      if(assignment.currency!==inv.currency)add("CURRENCY_MISMATCH",inv,line,0,[`${assignment.currency}/${inv.currency}`],"MEDIUM");
      const agreed=convertMinor(assignment.unitPriceMinor,assignment.currency,inv.currency,a.rates);if(line.unitPriceMinor>agreed)add("RATE_MISMATCH",inv,line,safe(BigInt(line.quantity)*BigInt(line.unitPriceMinor-agreed)),[assignment.id,`agreed_minor:${agreed}`]);
      if(line.quantity>assignment.quantity)add("QUANTITY_MISMATCH",inv,line,safe(BigInt(line.quantity-assignment.quantity)*BigInt(line.unitPriceMinor)),[assignment.id]);
      if(line.feeMinor>0)add("UNEXPECTED_FEES",inv,line,line.feeMinor,[`fee_minor:${line.feeMinor}`],"MEDIUM");
      const identity=`${assignment.billingScope}:${assignment.sourceId}${assignment.independentRepeat?':'+assignment.id:''}`;const prior=work.get(identity);if(prior){add("DUPLICATE_WORK_IDENTITY",inv,line,line.totalMinor,[prior.line.id,identity]);if(prior.invoice.contractId!==inv.contractId)add("CROSS_CONTRACT_BILLING",inv,line,line.totalMinor,[prior.invoice.id]);if(prior.invoice.vendorId!==inv.vendorId)add("CROSS_VENDOR_BILLING",inv,line,line.totalMinor,[prior.invoice.vendorId]);}else work.set(identity,{invoice:inv,line,assignment});
      const ds=line.deliverableIds.map(id=>a.deliverables.find(d=>d.id===id));if(!ds.length||ds.some(d=>!d||d.assignmentId!==assignment.id||d.verdict==='REVIEW_REQUIRED'))add("UNVERIFIED_WORK",inv,line,0,[assignment.id],"MEDIUM");if(ds.some(d=>d?.verdict==='REJECTED'))add("INCORRECT_WORK",inv,line,line.totalMinor,ds.filter(d=>d?.verdict==='REJECTED').map(d=>d!.id));
      for(const d of ds){if(!d)continue;const ch=canonicalHash(d.content.trim().toLowerCase());const previous=content.get(ch);if(previous&&previous.assignment.id!==assignment.id&&!assignment.independentRepeat&&!previous.assignment.independentRepeat)add("EXACT_CONTENT_DUPLICATE",inv,line,0,[d.id,previous.invoice.id],"MEDIUM");else content.set(ch,{invoice:inv,assignment});}
      const matching=a.payments.filter(p=>p.assignmentId===assignment.id&&p.vendorId===inv.vendorId);let paid=BigInt(0);for(const p of matching){if(p.reconciled)paid+=BigInt(convertMinor(p.amountMinor,p.currency,inv.currency,a.rates));else add("PAYMENT_REFERENCE_MISMATCH",inv,line,0,[p.id,p.reference],"MEDIUM");}if(paid>BigInt(0))add("PREVIOUSLY_PAID",inv,line,safe(paid>BigInt(line.totalMinor)?BigInt(line.totalMinor):paid),matching.map(p=>p.id));
    }
  }
  a.findings=findings;a.allocations=[];a.status="REVIEW_REQUIRED";appendAuditEvidence(a,actor.id,"AUDIT_ANALYSED",{inputsHash:inputHash(a),findingIds:findings.map(f=>f.id)});return totals(a);
}
export function decideFinding(a:AuditCase,actor:AuditActor,id:string,status:"CONFIRMED"|"FALSE_POSITIVE"|"DISPUTED",reason:string) {assertAuditAccess(a,actor);validateAudit(a);if(a.status!=="REVIEW_REQUIRED")error("Findings may only be resolved during review.");if(reason.trim().length<10)error("Provide at least 10 characters of evidence-based justification.");const f=a.findings.find(x=>x.id===id);if(!f)error("Finding not found.");f.status=status;f.reason=reason.trim();f.reviewerId=actor.id;f.resolvedAt=new Date().toISOString();a.allocations=allocateAdjustments(a);appendAuditEvidence(a,actor.id,"FINDING_DECIDED",{findingId:id,status,reason:f.reason,allocationsHash:canonicalHash(a.allocations)});}
export function allocateAdjustments(a:AuditCase):AdjustmentAllocation[] {
  const allocations:AdjustmentAllocation[]=[];
  for(const inv of a.invoices)for(const line of inv.lines){const confirmed=a.findings.filter(f=>f.lineId===line.id&&f.status==='CONFIRMED'&&f.exposureMinor>0);if(!confirmed.length)continue;
    // Each line is a bounded allocation pool. Full-line exclusions absorb all other findings.
    // Quantity and rate deductions overlap on excess units, so use a maximum rather than addition.
    const full=confirmed.filter(f=>fullRules.has(f.rule));const rate=confirmed.filter(f=>f.rule==='RATE_MISMATCH'||f.rule==='QUANTITY_MISMATCH');const paid=confirmed.filter(f=>f.rule==='PREVIOUSLY_PAID');const fees=confirmed.filter(f=>f.rule==='UNEXPECTED_FEES');
    const max=(fs:Finding[])=>fs.reduce((n,f)=>Math.max(n,f.exposureMinor),0);
    const amount=full.length?line.totalMinor:Math.min(line.totalMinor,Math.max(max(rate),max(paid))+max(fees));
    allocations.push({id:'allocation_'+canonicalHash({audit:a.id,line:line.id}).slice(0,24),lineId:line.id,findingIds:confirmed.map(f=>f.id),amountMinor:amount,currency:inv.currency,coverage:full.length?'ENTIRE_LINE':paid.length?'PAID_PORTION':rate.length?'EXCESS_RATE':'FEES'});
  }return allocations;
}
export function inputHash(a:AuditCase){return canonicalHash({vendors:a.vendors,assignments:a.assignments,deliverables:a.deliverables,invoices:a.invoices,payments:a.payments,rates:a.rates});}
export function totals(a:AuditCase){let invoiced=BigInt(0),deductions=BigInt(0),exposure=BigInt(0);const allocations=allocateAdjustments(a);for(const inv of a.invoices){invoiced+=BigInt(convertMinor(inv.totalMinor,inv.currency,a.reportingCurrency,a.rates));for(const line of inv.lines){const lineExposure=a.findings.filter(f=>f.lineId===line.id&&f.status!=='FALSE_POSITIVE').reduce((n,f)=>Math.max(n,f.exposureMinor),0);exposure+=BigInt(convertMinor(lineExposure,inv.currency,a.reportingCurrency,a.rates));const adjustment=allocations.find(x=>x.lineId===line.id);if(adjustment)deductions+=BigInt(convertMinor(adjustment.amountMinor,inv.currency,a.reportingCurrency,a.rates));}}return {currency:a.reportingCurrency,invoicedMinor:safe(invoiced),potentialExposureMinor:safe(exposure),confirmedDeductionsMinor:safe(deductions),verifiedPayableMinor:safe(invoiced-deductions),settledMinor:a.settledMinor,outstandingMinor:safe(invoiced-deductions-BigInt(a.settledMinor)),recoveredMinor:0};}
function snapshot(a:AuditCase){return canonicalHash({inputsHash:inputHash(a),findings:a.findings,allocations:a.allocations,totals:totals(a)});}
export function approveAudit(a:AuditCase,actor:AuditActor){assertAuditAccess(a,actor,['BUYER']);validateAudit(a);if(a.status==='APPROVED'){if(snapshot(a)!==a.approvedSnapshotHash)error("Approved audit snapshot integrity mismatch.");return;}if(a.status!=='REVIEW_REQUIRED'||a.findings.some(f=>f.status==='OPEN'||f.status==='DISPUTED'))error("Resolve all findings and disputes before audit approval.");a.allocations=allocateAdjustments(a);a.approvedBy=actor.id;a.approvedAt=new Date().toISOString();a.approvedSnapshotHash=snapshot(a);a.status='APPROVED';appendAuditEvidence(a,actor.id,'AUDIT_APPROVED',{snapshotHash:a.approvedSnapshotHash,totals:totals(a)});}
