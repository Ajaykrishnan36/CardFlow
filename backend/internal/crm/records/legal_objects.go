package records

// The Lawyer CRM use case (D-185): everything around a legal matter. A lead is the person, a
// case intake is one legal issue, an opportunity is the fee deal, and the matter is the real
// case; each matter keeps its own details, parties, documents, hearings, people and money.

var legalCaseKinds = opts("accident", "Accident / MACT", "property", "Property", "family", "Family", "criminal", "Criminal", "contract", "Contract / corporate", "other", "Other")

func legalMoreObjects() []ObjectDefinition {
	matter := ofReq(ofLookup("matterId", "Matter", "legal_matters"))
	detail := func(key, singular, plural, prefix string, fields ...ObjectField) ObjectDefinition {
		return ObjectDefinition{Key: key, Module: "legal", Singular: singular, Plural: plural, Icon: "file-text", Prefix: prefix,
			Description: "The facts only this kind of case needs, kept on its own matter.",
			ObjectBody:  ObjectBody{NameLabel: "Details", Statuses: []StatusOption{}, Fields: append([]ObjectField{matter}, fields...)}}
	}
	minor := []ObjectField{of("involvesMinor", "Involves a minor", "boolean"), ofLookup("guardianContactId", "Guardian", "contacts"), of("guardianConsent", "Guardian's consent verified", "boolean")}
	return []ObjectDefinition{
		{Key: "case_intakes", Module: "legal", Singular: "Case intake", Plural: "Case intakes", Icon: "clipboard-list", Prefix: "INT",
			Description: "One legal issue raised by a lead or client, with the chosen service, the opponent and the conflict check.",
			ObjectBody: ObjectBody{NameLabel: "Intake", StatusLabel: "Status", Statuses: []StatusOption{st("new", "New", "primary"), st("information", "Information collection", "primary"),
				st("documents_pending", "Documents pending", "warning"), st("assessment", "Legal assessment", "primary"), st("accepted", "Accepted", "success"),
				st("rejected", "Rejected", "danger"), st("converted", "Converted to matter", "success")},
				Fields: []ObjectField{ofLookup("leadId", "Lead", "leads"), ofLookup("accountId", "Client", "accounts"), ofLookup("contactId", "Client contact", "contacts"),
					ofLookup("serviceId", "Legal service", "catalog_items"), ofSelect("matterCategory", "Legal category", legalCategories), of("enquiryDate", "Enquiry date", "date"),
					of("issue", "Issue", "textarea"), of("incidentDate", "Incident date", "date"), of("incidentPlace", "Incident place", "text"),
					ObjectField{Key: "opponents", Label: "Opponent name(s)", Type: "text", HelpText: "Separate names with commas; each is conflict-checked"},
					ofSelect("urgency", "Urgency", opts("high", "High", "medium", "Medium", "low", "Low")), of("limitationDate", "Limitation date", "date"),
					ofSelect("conflictStatus", "Conflict check", opts("not_checked", "Not checked", "clear", "Clear", "review_required", "Review required", "conflict_found", "Conflict found")),
					ofLookup("assignedAdvocateId", "Assigned advocate", "users"), ofLookup("opportunityId", "Opportunity", "opportunities"), of("decisionRemarks", "Decision remarks", "textarea"),
					of("noticeVersion", "Privacy notice version", "text"), of("consentAt", "Consent taken at", "datetime")}}},
		{Key: "service_scopes", Module: "legal", Singular: "Service scope item", Plural: "Service scope", Icon: "list-checks", Prefix: "SCP",
			Description: "What each legal service covers: included or optional, extra charge and appearances.",
			ObjectBody: ObjectBody{NameLabel: "Scope item", StatusLabel: "Status", Statuses: []StatusOption{st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{ofReq(ofLookup("serviceId", "Legal service", "catalog_items")), ofSelect("inclusion", "Included?", opts("included", "Included", "optional", "Optional")),
					of("extraCharge", "Extra charge", "currency"), of("appearances", "Court appearances", "number"), of("description", "Description", "textarea")}}},
		{Key: "service_requirements", Module: "legal", Singular: "Service document", Plural: "Service documents", Icon: "file-check", Prefix: "SRQ",
			Description: "What the client must give for each legal service; copied to the checklist of each new matter.",
			ObjectBody: ObjectBody{NameLabel: "Document", StatusLabel: "Status", Statuses: []StatusOption{st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{ofReq(ofLookup("serviceId", "Legal service", "catalog_items")), ofSelect("need", "Needed", opts("required", "Required", "optional", "Optional", "if_applicable", "If applicable")),
					of("instructions", "Instructions for the client", "textarea")}}},
		{Key: "courts", Module: "legal", Singular: "Court", Plural: "Court directory", Icon: "landmark", Prefix: "CRT",
			Description: "Courts and tribunals, reused on matters and hearings.",
			ObjectBody: ObjectBody{NameLabel: "Court", Statuses: []StatusOption{}, Fields: []ObjectField{of("courtType", "Type", "text"), of("complex", "Court complex", "text"),
				of("district", "City / district", "text"), of("state", "State", "text"), of("halls", "Halls", "text"), of("address", "Address", "textarea")}}},
		{Key: "advocate_profiles", Module: "legal", Singular: "Advocate", Plural: "Advocates", Icon: "user-check", Prefix: "ADV",
			Description: "The firm's advocates: Bar Council enrolment, practice areas and role.",
			ObjectBody: ObjectBody{NameLabel: "Advocate", StatusLabel: "Status", Statuses: []StatusOption{st("active", "Active", "success"), st("inactive", "Inactive", "neutral")},
				Fields: []ObjectField{ofLookup("userId", "User", "users"), of("barEnrolment", "Bar Council enrolment no.", "text"), of("practiceAreas", "Practice areas", "text"),
					ofSelect("advocateRole", "Role", opts("main", "Main advocate", "senior", "Senior advocate", "junior", "Junior advocate")), of("phone", "Phone", "phone"), of("email", "Email", "email")}}},
		{Key: "conflict_checks", Module: "legal", Singular: "Conflict check", Plural: "Conflict checks", Icon: "shield-alert", Prefix: "CFL",
			Description: "Names searched against clients and opposing parties. The system flags; an advocate decides.",
			ObjectBody: ObjectBody{NameLabel: "Check", StatusLabel: "Result", Statuses: []StatusOption{st("clear", "Clear", "success"), st("review_required", "Review required", "warning"), st("conflict_found", "Conflict found", "danger")},
				Fields: []ObjectField{ofLookup("leadId", "Lead", "leads"), ofLookup("intakeId", "Intake", "case_intakes"), ofLookup("contactId", "Client contact", "contacts"), ofLookup("accountId", "Client", "accounts"),
					ofReq(of("searchedNames", "Names searched", "text")), of("matchCount", "Possible matches", "number"), of("matches", "Possible matches", "textarea"),
					ofLookup("reviewedBy", "Reviewed by", "users"), of("reviewedAt", "Reviewed at", "datetime"), of("decisionReason", "Reason for the decision", "textarea")}}},
		detail("accident_details", "Accident details", "Accident details", "ACD", append([]ObjectField{of("accidentAt", "Date and time", "datetime"), of("place", "Place", "text"), of("vehicleNumbers", "Vehicle numbers", "text"),
			of("firNumber", "FIR no.", "text"), of("policeStation", "Police station", "text"), of("injury", "Injury type", "text"), of("hospital", "Hospital", "text"), of("insurer", "Insurer", "text"),
			of("policyNumber", "Policy no.", "text"), of("claimAmount", "Claim amount", "currency"), of("mactNumber", "MACT case no.", "text")}, minor...)...),
		detail("property_details", "Property details", "Property details", "PRD", of("surveyNumber", "Survey no.", "text"), of("village", "Village", "text"), of("taluk", "Taluk", "text"), of("district", "District", "text"),
			of("address", "Property address", "textarea"), of("extent", "Extent", "text"), of("owners", "Owner names", "text"), of("pattaChitta", "Patta / Chitta no.", "text"), of("saleDeed", "Sale deed no.", "text"), of("ecPeriod", "EC period", "text")),
		detail("family_details", "Family details", "Family details", "FMD", append([]ObjectField{of("marriageDate", "Marriage date", "date"), of("marriagePlace", "Marriage place", "text"), of("spouse", "Spouse details", "text"),
			of("children", "Children", "text"), of("custody", "Custody", "text"), of("maintenance", "Maintenance claimed", "currency")}, minor...)...),
		detail("criminal_details", "Criminal details", "Criminal details", "CMD", of("firNumber", "FIR no.", "text"), of("policeStation", "Police station", "text"), of("sections", "Sections", "text"),
			of("arrestDate", "Arrest date", "date"), of("bailStatus", "Bail status", "text"), of("custody", "Custody", "text")),
		detail("contract_details", "Contract details", "Contract details", "CTD", of("agreementDate", "Agreement date", "date"), of("parties", "Parties", "text"), of("contractValue", "Contract value", "currency"),
			of("breach", "Breach", "textarea"), of("noticeDates", "Notice dates", "text"), of("claimAmount", "Claim amount", "currency")),
		{Key: "case_parties", Module: "legal", Singular: "Case party", Plural: "Case parties", Icon: "users", Prefix: "PTY",
			Description: "Everyone on a matter and their role; every name feeds the conflict check.",
			ObjectBody: ObjectBody{NameLabel: "Party name", Statuses: []StatusOption{}, Fields: []ObjectField{matter, ofSelect("partyRole", "Role", opts("client", "Client", "petitioner", "Petitioner / plaintiff", "respondent", "Respondent / defendant",
				"opponent", "Opposing party", "opponent_advocate", "Opposing advocate", "witness", "Witness", "insurer", "Insurance company", "police", "Police station", "other", "Other")),
				ofLookup("contactId", "Linked contact", "contacts"), ofLookup("accountId", "Linked account", "accounts"), of("phone", "Phone", "phone"), of("address", "Address", "textarea"), of("notes", "Notes", "textarea")}}},
		{Key: "client_requirements", Module: "legal", Singular: "Required document", Plural: "Document checklist", Icon: "check-square", Prefix: "CRQD",
			Description: "What this matter still needs from the client: requested, received and verified.",
			ObjectBody: ObjectBody{NameLabel: "Document", StatusLabel: "Status", Statuses: []StatusOption{st("not_requested", "Not requested", "neutral"), st("requested", "Requested", "primary"), st("received", "Received", "primary"),
				st("under_verification", "Under verification", "warning"), st("verified", "Verified", "success"), st("rejected", "Rejected – resubmit", "danger")},
				Fields: []ObjectField{matter, ofSelect("need", "Needed", opts("required", "Required", "optional", "Optional", "if_applicable", "If applicable")), of("instructions", "Instructions", "textarea"),
					of("requestedOn", "Requested on", "date"), of("receivedOn", "Received on", "date"), ofLookup("documentId", "Document", "legal_documents")}}},
		{Key: "legal_documents", Module: "legal", Singular: "Case document", Plural: "Case documents", Icon: "folder", Prefix: "LDOC",
			Description: "The document register of a matter. Files inherit the matter's access.",
			ObjectBody: ObjectBody{NameLabel: "Document", StatusLabel: "Verification", Statuses: []StatusOption{st("received", "Received", "primary"), st("under_verification", "Under verification", "warning"),
				st("verified", "Verified", "success"), st("rejected", "Rejected – resubmit", "danger")},
				Fields: []ObjectField{matter, ofLookup("hearingId", "Hearing", "court_hearings"), ofSelect("category", "Category", opts("client_id", "Client ID", "accident", "Accident", "property", "Property", "court_filing", "Court filing",
					"court_order", "Court order", "settlement", "Settlement", "evidence", "Evidence", "agreement", "Agreement", "vakalatnama", "Vakalatnama", "financial", "Financial", "correspondence", "Correspondence")),
					ofSelect("sourceOf", "Source", opts("client", "Client", "court", "Court", "opponent", "Opponent", "office", "Our office")), ofSelect("confidentiality", "Confidentiality", opts("normal", "Normal", "confidential", "Confidential", "privileged", "Privileged")),
					of("originalHeld", "Physical original held at", "text"), ofLookup("verifiedBy", "Verified by", "users"), of("verifiedOn", "Verified on", "date"), of("remarks", "Remarks", "textarea"),
					of("documentVersion", "Version", "number"), of("superseded", "Superseded", "boolean"), of("electronicEvidence", "Electronic evidence", "boolean"), of("sourceDevice", "Source device", "text"),
					ObjectField{Key: "fileHash", Label: "SHA-256 hash", Type: "text"}, ofSelect("section63", "Section 63 BSA certificate", opts("not_needed", "Not needed", "pending", "Pending", "obtained", "Obtained"))}}},
		{Key: "advocate_assignments", Module: "legal", Singular: "Advocate assignment", Plural: "Advocate assignments", Icon: "user-plus", Prefix: "ASG",
			Description: "Who works on a matter. An active assignment gives access; ending it removes access and keeps the history.",
			ObjectBody: ObjectBody{NameLabel: "Assignment", StatusLabel: "Status", Statuses: []StatusOption{st("active", "Active", "success"), st("ended", "Ended", "neutral")},
				Fields: []ObjectField{matter, ofReq(ofLookup("advocateId", "Advocate", "users")), ofSelect("assignmentRole", "Role", opts("primary", "Primary", "supporting", "Supporting", "reviewing", "Reviewing")),
					ofLookup("assignedBy", "Assigned by", "users"), of("startDate", "Start date", "date"), of("endDate", "End date", "date"), of("responsibilities", "Responsibilities", "textarea"), of("reassignmentReason", "Reassignment reason", "textarea")}}},
		{Key: "legal_deadlines", Module: "legal", Singular: "Legal deadline", Plural: "Legal deadlines", Icon: "alarm-clock", Prefix: "DLN",
			Description: "Limitation and statutory dates worked out from their trigger. Confirm each with the advocate.",
			ObjectBody: ObjectBody{NameLabel: "Deadline", StatusLabel: "Status", Statuses: []StatusOption{st("open", "Open", "primary"), st("done", "Done", "success"), st("missed", "Missed", "danger"), st("condoned", "Delay condoned", "warning")},
				Fields: []ObjectField{matter, ofSelect("rule", "Rule", opts("ni138_notice", "S.138 NI Act: demand notice (30 days from return memo)", "ni138_complaint", "S.138 NI Act: complaint (after 15-day cure, within 1 month)",
					"caveat", "S.148A CPC: caveat (90 days)", "section80", "S.80 CPC: notice to Government (2 months)", "commercial_ws", "Commercial: written statement (120 days)", "commercial_appeal", "Commercial: appeal (60 days)",
					"civil_appeal", "High Court appeal (90 days)", "custom", "Other date")),
					ofReq(of("triggerDate", "Trigger date", "date")), of("earliestDate", "Not before", "date"), of("dueDate", "Due date", "date"), of("doneOn", "Done on", "date"), of("reminded", "Reminders sent", "text"), of("notes", "Notes", "textarea")}}},
		{Key: "legal_notices", Module: "legal", Singular: "Legal notice", Plural: "Legal notices", Icon: "mail", Prefix: "NTC",
			Description: "Notices sent and received: dispatch, delivery, cure period and reply.",
			ObjectBody: ObjectBody{NameLabel: "Notice", StatusLabel: "Status", Statuses: []StatusOption{st("draft", "Draft", "neutral"), st("sent", "Sent", "primary"), st("served", "Served", "primary"), st("refused", "Refused", "warning"), st("replied", "Replied", "success")},
				Fields: []ObjectField{matter, ofSelect("direction", "Direction", opts("sent", "Sent", "received", "Received")), of("statute", "Statute", "text"), ofSelect("mode", "Mode", opts("rpad", "RPAD", "speed_post", "Speed post", "email", "Email", "hand", "By hand")),
					of("trackingNumber", "Tracking no.", "text"), of("sentOn", "Sent on", "date"), of("servedOn", "Served / refused on", "date"), of("cureDays", "Cure period (days)", "number"), of("cureExpiry", "Cure period ends", "date"), of("replyDue", "Reply due", "date"), of("replyOn", "Reply received", "date")}}},
		{Key: "case_updates", Module: "legal", Singular: "Case update", Plural: "Case updates", Icon: "message-square", Prefix: "UPD",
			Description: "Progress notes. Internal notes stay inside; only an approved client summary may go to the client.",
			ObjectBody: ObjectBody{NameLabel: "Update", Statuses: []StatusOption{}, Fields: []ObjectField{matter, of("updateDate", "Date", "date"), of("internalSummary", "Internal summary", "textarea"), of("clientSummary", "Client-safe summary", "textarea"),
				of("privileged", "Privileged", "boolean"), of("approvedForClient", "Approved for the client", "boolean")}}},
		{Key: "payment_milestones", Module: "legal", Singular: "Payment milestone", Plural: "Payment milestones", Icon: "calendar", Prefix: "PMS",
			Description: "The agreed fee schedule: advance, stage-wise payments and instalments.",
			ObjectBody: ObjectBody{NameLabel: "Milestone", StatusLabel: "Status", Statuses: []StatusOption{st("not_due", "Not due", "neutral"), st("due", "Due", "warning"), st("invoiced", "Invoiced", "primary"), st("paid", "Paid", "success")},
				Fields: []ObjectField{ofLookup("matterId", "Matter", "legal_matters"), ofLookup("quoteId", "Quote", "quotes"), ofReq(of("amount", "Amount", "currency")), of("dueDate", "Due date", "date"), of("trigger", "Due on", "text")}}},
		{Key: "legal_invoices", Module: "legal", Singular: "Fee invoice", Plural: "Fee invoices", Icon: "receipt", Prefix: "LIN",
			Description: "Professional fee and reimbursable expenses kept apart, with the GST treatment and TDS. Confirm tax with your accountant.",
			ObjectBody: ObjectBody{NameLabel: "Invoice", StatusLabel: "Status", Statuses: []StatusOption{st("draft", "Draft", "neutral"), st("sent", "Sent", "primary"), st("partial", "Part paid", "warning"), st("paid", "Paid", "success"), st("void", "Void", "neutral")},
				Fields: []ObjectField{matter, ofLookup("milestoneId", "Milestone", "payment_milestones"), of("invoiceDate", "Date", "date"), ofReq(of("grossFee", "Professional fee", "currency")), of("reimbursable", "Reimbursable expenses", "currency"),
					ofSelect("serviceNature", "Service", opts("legal", "Legal service", "non_legal", "Non-legal service")), of("sacCode", "SAC", "text"), ofSelect("taxRegime", "GST treatment", opts("exempt", "Exempt", "rcm", "Reverse charge (client pays)", "forward", "Forward charge")),
					of("gstAmount", "GST billed", "currency"), of("total", "Invoice total", "currency"), of("cashReceived", "Cash received", "currency"), of("tdsDeducted", "TDS deducted", "currency"), of("balance", "Balance", "currency")}}},
		{Key: "legal_payments", Module: "legal", Singular: "Fee payment", Plural: "Fee payments", Icon: "banknote", Prefix: "LPY",
			Description: "Money received against a matter: cash and TDS apart, so TDS never shows as unpaid.",
			ObjectBody: ObjectBody{NameLabel: "Payment", Statuses: []StatusOption{}, Fields: []ObjectField{matter, ofLookup("invoiceId", "Invoice", "legal_invoices"), of("paidOn", "Date", "date"), ofReq(of("amount", "Cash received", "currency")),
				of("tds", "TDS deducted", "currency"), ofSelect("mode", "Mode", opts("upi", "UPI", "bank", "Bank", "cash", "Cash", "cheque", "Cheque")), of("reference", "Reference no.", "text"),
				ofSelect("appliesTo", "For", opts("fee", "Professional fee", "expense", "Expense advance")), of("isRefund", "Refund", "boolean")}}},
		{Key: "case_expenses", Module: "legal", Singular: "Case expense", Plural: "Case expenses", Icon: "wallet", Prefix: "CEXP",
			Description: "Court fees, stamps, travel and filing, separate from fees; team members' expenses need approval.",
			ObjectBody: ObjectBody{NameLabel: "Expense", StatusLabel: "Approval", Statuses: []StatusOption{st("pending", "Pending", "warning"), st("approved", "Approved", "success"), st("rejected", "Rejected", "danger")},
				Fields: []ObjectField{matter, ofSelect("expenseType", "Type", opts("court_fee", "Court fee", "stamp", "Stamp paper", "typing", "Typing / Xerox", "travel", "Travel", "filing", "Filing", "clerk", "Clerk", "other", "Other")),
					ofReq(of("amount", "Amount", "currency")), of("expenseDate", "Date", "date"), ofLookup("paidBy", "Paid by", "users"), of("billableToClient", "Recoverable from client", "boolean"), ofLookup("approvedBy", "Approved by", "users")}}},
	}
}

// legalBlueprintObjects: ethical walls and editable deadline periods (D-187).
func legalBlueprintObjects() []ObjectDefinition {
	rule := opts("ni138_notice", "S.138 NI Act: demand notice", "ni138_complaint", "S.138 NI Act: complaint", "caveat", "S.148A CPC: caveat", "section80", "S.80 CPC: notice to Government",
		"commercial_ws", "Commercial: written statement", "commercial_appeal", "Commercial: appeal", "civil_appeal", "High Court appeal", "custom", "Other")
	return []ObjectDefinition{
		{Key: "ethical_walls", Module: "legal", Singular: "Ethical wall", Plural: "Ethical walls", Icon: "shield-off", Prefix: "WALL",
			Description: "Keeps a named person out of one matter, whatever their role allows. Only the main advocate sets or lifts it.",
			ObjectBody: ObjectBody{NameLabel: "Wall", StatusLabel: "Status", Statuses: []StatusOption{st("active", "Active", "danger"), st("lifted", "Lifted", "neutral")},
				Fields: []ObjectField{ofReq(ofLookup("matterId", "Matter", "legal_matters")), ofReq(ofLookup("userId", "Kept out", "users")), ofReq(of("reason", "Reason", "textarea"))}}},
		{Key: "data_breaches", Module: "legal", Singular: "Data breach", Plural: "Data breach log", Icon: "shield-alert", Prefix: "BRC",
			Description: "Personal data that leaked or was lost: when it was found, who was affected, and when the Board and the people were told (DPDP).",
			ObjectBody: ObjectBody{NameLabel: "Breach", StatusLabel: "Status", Statuses: []StatusOption{st("open", "Open", "danger"), st("board_informed", "Board informed", "warning"), st("reported", "Detailed report sent", "primary"), st("closed", "Closed", "success")},
				Fields: []ObjectField{ofReq(of("discoveredAt", "Found at", "datetime")), ofReq(of("whatHappened", "What happened", "textarea")), of("dataAffected", "Data affected", "textarea"),
					of("peopleAffected", "People affected", "number"), of("affectedNames", "Who was affected", "textarea"), of("boardInformedAt", "Board informed at", "datetime"),
					of("peopleInformedAt", "People informed at", "datetime"), of("reportDueAt", "Detailed report due", "datetime"), of("reportSentAt", "Detailed report sent at", "datetime"),
					of("actionsTaken", "What was done", "textarea")}}},
		{Key: "time_entries", Module: "legal", Singular: "Time entry", Plural: "Time entries", Icon: "clock", Prefix: "TIME",
			Description: "Minutes spent on a matter. Billable time at the rate gives its value; the matter adds it up.",
			ObjectBody: ObjectBody{NameLabel: "Work done", Statuses: []StatusOption{st("open", "Not billed", "neutral"), st("billed", "Billed", "success"), st("written_off", "Not charged", "neutral")},
				Fields: []ObjectField{ofReq(ofLookup("matterId", "Matter", "legal_matters")), of("workDate", "Date", "date"), ofReq(of("minutes", "Minutes", "number")),
					ofSelect("activity", "Activity", opts("hearing", "Court appearance", "drafting", "Drafting", "research", "Research", "meeting", "Client meeting", "call", "Call", "travel", "Travel", "review", "Review", "other", "Other")),
					of("billable", "Billable", "boolean"), of("rate", "Hourly rate", "currency"), of("amount", "Value", "currency"), ofLookup("userId", "By", "users")}}},
		{Key: "legal_requests", Module: "legal", Singular: "Legal request", Plural: "Legal requests", Icon: "inbox", Prefix: "LRQ",
			Description: "A request from a colleague to the legal team (in-house): what is needed and by when. Accepting it opens an internal matter.",
			ObjectBody: ObjectBody{NameLabel: "Request", StatusLabel: "Status", Statuses: []StatusOption{st("new", "New", "primary"), st("triaged", "Accepted", "warning"), st("in_progress", "In progress", "primary"),
				st("done", "Done", "success"), st("declined", "Declined", "neutral")},
				Fields: []ObjectField{ofReq(of("details", "What is needed", "textarea")), of("department", "Department", "text"), of("neededBy", "Needed by", "date"),
					ofSelect("requestType", "Type", opts("contract_review", "Contract review", "nda", "NDA", "notice", "Legal notice", "opinion", "Opinion", "dispute", "Dispute", "compliance", "Compliance", "other", "Other")),
					ofLookup("counselId", "Counsel", "users"), ofLookup("matterId", "Matter", "legal_matters"), of("outcome", "Outcome", "textarea")}}},
		{Key: "deadline_templates", Module: "legal", Singular: "Deadline rule", Plural: "Deadline rules", Icon: "alarm-clock", Prefix: "DRL",
			Description: "The periods the CRM uses to work out a deadline. They are data, not law: an advocate checks each one and every date it computes.",
			ObjectBody: ObjectBody{NameLabel: "Rule", StatusLabel: "Status", Statuses: []StatusOption{st("active", "In use", "success"), st("inactive", "Not used", "neutral")},
				Fields: []ObjectField{ofReq(ofSelect("ruleKey", "Applies to", rule)), of("periodDays", "Period (days)", "number"), of("periodMonths", "Period (months)", "number"),
					of("earliestDays", "Not before (days after trigger)", "number"), of("source", "Source", "text"), of("lastCheckedOn", "Last checked by a lawyer", "date"), of("checkedBy", "Checked by", "text")}}},
	}
}

// legalBlueprintUpgrades: the fields the validation blueprint asked for (D-187).
func legalBlueprintUpgrades() map[string]objectUpgrade {
	return map[string]objectUpgrade{
		"conflict_checks": {fields: []ObjectField{ofLookup("matterId", "Matter", "legal_matters")},
			statuses: []StatusOption{st("pending", "Awaiting decision", "warning"), st("waived", "Waived with reason", "primary")}},
		"legal_deadlines": {fields: []ObjectField{of("confirmed", "Confirmed by the advocate", "boolean"), ofLookup("confirmedBy", "Confirmed by", "users"), of("confirmedOn", "Confirmed on", "date"),
			of("changeReason", "Why the date changed", "textarea"), of("history", "Date history (kept automatically)", "textarea")},
			statuses: []StatusOption{st("superseded", "Superseded", "neutral")}},
		"legal_matters": {fields: []ObjectField{of("reopenReason", "Why it was reopened", "textarea")}},
	}
}

// legalConflictOptions: an intake shows when its check awaits a decision or was waived (D-187).
func legalConflictOptions() map[string]objectUpgrade {
	return map[string]objectUpgrade{"case_intakes": {options: map[string][]Option{"conflictStatus": {{Value: "waived", Label: "Waived with reason"}, {Value: "pending", Label: "Awaiting decision"}}}}}
}

// legalExtraUpgrades: fields for D-188.
func legalExtraUpgrades() map[string]objectUpgrade {
	return map[string]objectUpgrade{
		"court_hearings": {fields: []ObjectField{of("vakalatnamaOverride", "Appeared without a filed vakalatnama because", "textarea")}},
		"legal_matters": {fields: []ObjectField{ofSelect("matterType", "Matter for", opts("client", "A client", "internal", "Our own organisation (in-house)", "retainer", "Retainer request")),
			of("timeMinutes", "Time spent (minutes)", "number"), of("timeValue", "Billable time value", "currency"), of("expensesTotal", "Expenses (firm-borne)", "currency"),
			of("derivedProfit", "Profit (derived: fee received − expenses − unbilled time)", "currency"), ofLookup("requestId", "Legal request", "legal_requests"),
			of("ecourtsStatus", "eCourts status (as last checked)", "text"), of("ecourtsCheckedOn", "eCourts checked on", "date")}},
		"legal_documents": {fields: []ObjectField{of("needsClientSignature", "Client must sign (in the portal)", "boolean"), of("clientSignedName", "Signed by (typed name)", "text"),
			of("clientSignedAt", "Signed at", "datetime"), of("clientSignedIp", "Signed from (IP)", "text"), of("clientSignedAgent", "Signed on (browser)", "text")}},
		"privacy_requests": {fields: []ObjectField{of("erasureNoticeAt", "Erasure notice given at", "datetime"), of("eraseAfter", "Can be erased after", "datetime"), of("noticeSentTo", "Notice sent to", "text")}},
	}
}

// legalAcceptUpgrades: what must be recorded when a client accepts a quote.
func legalAcceptUpgrades() map[string]objectUpgrade {
	only := func(f ObjectField) ObjectField { f.Only = "legal"; return f }
	return map[string]objectUpgrade{"quotes": {fields: []ObjectField{
		only(of("acceptedOn", "Client accepted on", "date")),
		only(ofSelect("acceptanceMethod", "Accepted by", opts("signed", "Signed letter", "email", "Email", "whatsapp", "WhatsApp", "in_person", "In person"))),
		only(of("engagementSignedOn", "Engagement letter signed", "date")),
		only(ofSelect("paymentTerms", "Payment terms", opts("full_advance", "Full advance", "advance_balance", "Advance + balance", "stage_wise", "Stage-wise", "per_appearance", "Per appearance"))),
		only(of("advanceAmount", "Advance agreed", "currency")),
	}}}
}

// legalUpgrades adds this round's fields to the legal objects businesses already have.
func legalUpgrades() map[string]objectUpgrade {
	return map[string]objectUpgrade{
		"quotes": {statuses: []StatusOption{st("in_review", "In review", "warning"), st("viewed", "Viewed", "primary"), st("superseded", "Superseded", "neutral")}},
		"legal_matters": {fields: []ObjectField{ofLookup("intakeId", "Case intake", "case_intakes"), ofLookup("quoteId", "Accepted quote", "quotes"), ofLookup("courtId", "Court", "courts"),
			ObjectField{Key: "cnrNumber", Label: "CNR number", Type: "text", HelpText: "16 characters, from eCourts"}, of("filingNumber", "Filing number", "text"), ofLookup("primaryAdvocateId", "Primary advocate", "users"),
			ofSelect("caseKind", "Case type", legalCaseKinds), ofSelect("priority", "Priority", opts("high", "High", "medium", "Medium", "low", "Low")), of("limitationDate", "Limitation / key deadline", "date"),
			of("acceptedOn", "Client accepted on", "date"), ofSelect("acceptanceMethod", "Accepted by", opts("signed", "Signed letter", "email", "Email", "whatsapp", "WhatsApp", "in_person", "In person")),
			of("engagementSignedOn", "Engagement letter signed", "date"), of("vakalatnamaSignedOn", "Vakalatnama signed", "date"), of("vakalatnamaFiledOn", "Vakalatnama filed", "date"),
			ofSelect("vakalatnamaStatus", "Vakalatnama", opts("not_needed", "Not needed", "pending", "Pending", "filed", "Filed", "withdrawn", "Withdrawn")),
			of("feeReceived", "Fee received (with TDS)", "currency"), of("outstanding", "Outstanding", "currency"), ofSelect("closureReason", "Closure reason", opts("judgment", "Judgment", "settlement", "Settlement", "withdrawal", "Withdrawal", "advice_complete", "Advice completed", "other", "Other")),
			of("balanceWrittenOff", "Balance written off", "boolean"), of("retentionUntil", "Retain file until", "date"), of("legalHold", "Legal hold", "boolean")},
			statuses: []StatusOption{st("documentation", "Documentation pending", "warning"), st("preparation", "Under preparation", "primary"), st("filed", "Filed", "primary"), st("hearing", "Hearing in progress", "primary"),
				st("awaiting_judgment", "Awaiting judgment", "warning"), st("judgment", "Judgment received", "success"), st("appeal", "Appeal in progress", "warning")}},
		"court_hearings": {fields: []ObjectField{ofLookup("courtId", "Court", "courts"), ofLookup("assignedAdvocateId", "Assigned advocate", "users"), of("ourSubmission", "Our submission", "textarea"), of("opponentSubmission", "Opponent submission", "textarea"),
			ObjectField{Key: "judgeRemarks", Label: "Judge's remarks (advocate's note)", Type: "textarea"}, of("proceedings", "Proceedings summary", "textarea"), of("courtOrder", "Court order / direction", "textarea"),
			ofSelect("hearingOutcome", "Outcome", opts("adjourned", "Adjourned", "arguments", "Arguments heard", "evidence", "Evidence recorded", "order", "Order passed", "judgment", "Judgment")),
			ofSelect("nextPurpose", "Next hearing purpose", opts("filing", "Filing", "evidence", "Evidence", "arguments", "Arguments", "orders", "Orders", "documents", "Document submission", "other", "Other")),
			of("followUp", "Follow-up actions", "textarea")}, statuses: []StatusOption{st("not_reached", "Not reached", "warning")}},
		"tasks": {fields: []ObjectField{{Key: "matterId", Label: "Matter", Type: "lookup", Lookup: "legal_matters", Only: "legal"}}},
	}
}
