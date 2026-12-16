const Organization = require("../models/Organization");
const User = require("../models/User");
const SubscriptionPlan = require("../models/SubscriptionPlan");
const ClientSubscription = require("../models/ClientSubscription");
const Franchise = require("../models/Franchise");

const timezone = "Asia/Kolkata";
const offset = 330 * 60000;
const oneDay = 86400000;

function dateKey(time) {
  return new Date(time + offset).toISOString().slice(0, 10);
}

function dayStart(key) {
  if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return NaN;
  const date = Date.parse(key + "T00:00:00+05:30");
  return Number.isFinite(date) && dateKey(date) === key ? date : NaN;
}

function monthStart(key, delta = 0) {
  const [year, month] = key.split("-").map(Number);
  return Date.UTC(year, month - 1 + delta, 1) - offset;
}

function shiftMonth(time, delta) {
  const key = dateKey(time);
  const elapsed = time - monthStart(key);
  return Math.min(monthStart(key, delta) + elapsed, monthStart(key, delta + 1));
}

function resolveRange(query, now = Date.now()) {
  const range = query.range ?? "thisMonth";
  const today = dateKey(now);
  const day = dayStart(today);
  const month = monthStart(today);
  const previousMonth = monthStart(today, -1);
  let end = now;
  let start;
  switch (range) {
    case "today": start = day; break;
    case "last7Days": start = day - 6 * oneDay; break;
    case "last30Days": start = day - 29 * oneDay; break;
    case "thisMonth": start = month; break;
    case "lastMonth": start = previousMonth; end = month; break;
    case "last3Months": start = monthStart(today, -2); break;
    case "last6Months": start = monthStart(today, -5); break;
    case "thisYear": start = dayStart(today.slice(0, 4) + "-01-01"); break;
    case "allTime": start = null; break;
    case "custom": {
      start = dayStart(query.start);
      const last = dayStart(query.end);
      if (!Number.isFinite(start) || !Number.isFinite(last) || start > last || last > day ||
          last - start > 3660 * oneDay) return null;
      end = Math.min(last + oneDay, now);
      break;
    }
    default: return null;
  }
  const calendarShift = { thisMonth: -1, lastMonth: -1, last3Months: -3, last6Months: -6, thisYear: -12 }[range];
  const daysShift = { today: 1, last7Days: 7, last30Days: 30 }[range];
  const comparisonStart = calendarShift ? shiftMonth(start, calendarShift) :
    daysShift ? start - daysShift * oneDay : start === null ? null : start - (end - start);
  const comparisonEnd = calendarShift ? shiftMonth(end, calendarShift) :
    daysShift ? end - daysShift * oneDay : start;
  return {
    range, start, end, month, previousMonth, now,
    daily: start !== null && end - start <= 62 * oneDay,
    comparisonStart, comparisonEnd,
  };
}

function timestampFilter(start, end) {
  return { createdAt: { $type: "date", ...(start !== null && { $gte: new Date(start) }), $lt: new Date(end) } };
}

function dated(start, end) {
  return { $match: timestampFilter(start, end) };
}

function usesWindow(start, end) {
  return { $and: [
    { $eq: [{ $type: "$createdAt" }, "date"] },
    { $gte: ["$createdAt", new Date(start)] },
    { $lt: ["$createdAt", new Date(end)] },
  ] };
}

function groupCount(field) {
  return [{ $group: { _id: "$" + field, count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }];
}

function trend(range, role = false, value = false) {
  return [dated(range.start, range.end), { $group: {
    _id: { bucket: { $dateToString: { date: "$createdAt", timezone, format: range.daily ? "%Y-%m-%d" : "%Y-%m" } },
      ...(role && { role: "$role" }) },
    count: { $sum: 1 },
    ...(value && { value: { $sum: "$assignedValue" } }),
  } }];
}

function periods(range) {
  const previousMonthEnd = Math.min(range.month, range.previousMonth + (range.now - range.month));
  const windows = {
    currentMonth: usesWindow(range.month, range.now),
    previousMonthEquivalent: usesWindow(range.previousMonth, previousMonthEnd),
    selected: usesWindow(range.start ?? 0, range.end),
    previous: range.start === null ? false : usesWindow(range.comparisonStart, range.comparisonEnd),
  };
  return [{ $group: { _id: null, ...Object.fromEntries(Object.entries(windows)
    .map(([key, condition]) => [key, { $sum: { $cond: [condition, 1, 0] } }])) } }];
}

function recent(range) {
  return [dated(range.start, range.end), { $sort: { createdAt: -1, _id: -1 } }, { $limit: 6 }];
}

function monthlyValue(range) {
  return [{ $group: { _id: null,
    total: { $sum: "$assignedValue" },
    unavailable: { $sum: { $cond: [{ $eq: ["$assignedValue", null] }, 1, 0] } },
    currentMonth: { $sum: { $cond: [usesWindow(range.month, range.now), "$assignedValue", 0] } },
    previousMonth: { $sum: { $cond: [usesWindow(range.previousMonth, range.month), "$assignedValue", 0] } },
    selected: { $sum: { $cond: [
      usesWindow(range.start ?? 0, range.end),
      "$assignedValue", 0,
    ] } },
  } }];
}

function trendRows(range, organizations, users, subscriptions) {
  const keys = [...organizations, ...users, ...subscriptions].map((row) => row._id.bucket).sort();
  if (range.start === null && !keys.length) return [];
  const firstKey = range.start === null ? keys[0] : dateKey(range.start);
  const first = range.daily ? dayStart(firstKey) : monthStart(firstKey);
  const rows = new Map();
  for (let date = first; date < range.end; date = range.daily ? date + oneDay : monthStart(dateKey(date), 1)) {
    const key = dateKey(date).slice(0, range.daily ? 10 : 7);
    rows.set(key, { date: key, organizations: 0, subscriptions: 0, users: 0, doctors: 0, patients: 0, staff: 0, otherUsers: 0, assignedValue: 0 });
  }
  for (const { _id, count } of organizations) rows.get(_id.bucket).organizations = count;
  for (const { _id, count, value } of subscriptions) {
    Object.assign(rows.get(_id.bucket), { subscriptions: count, assignedValue: value });
  }
  for (const { _id, count } of users) {
    const row = rows.get(_id.bucket);
    row.users += count;
    const role = { doctor: "doctors", patient: "patients", staff: "staff" }[_id.role] || "otherUsers";
    row[role] += count;
  }
  return [...rows.values()];
}

async function getPlatformAnalytics(req, res, next) {
  const range = resolveRange(req.query);
  if (!range) return res.status(400).json({ success: false, message: "Invalid analytics date range." });
  const run = (model, pipeline) => model.aggregate(pipeline).option({ maxTimeMS: 12000 }).exec();
  try {
    const [[organizations], [users], [subscriptions], plans] = await Promise.all([
      run(Organization, [{ $facet: {
        status: groupCount("status"), types: groupCount("organizationType"),
        periods: periods(range), trend: trend(range),
        recent: [...recent(range), { $lookup: {
          from: Franchise.collection.name, localField: "_id", foreignField: "organizationId",
          pipeline: [{ $project: { _id: 1 } }, { $limit: 1 }], as: "franchise",
        } }, { $project: { name: 1, status: 1, organizationType: 1, createdAt: 1,
          franchiseId: { $arrayElemAt: ["$franchise._id", 0] } } }],
      } }]),
      run(User, [{ $facet: {
        roles: groupCount("role"), periods: periods(range), trend: trend(range, true),
        recent: [...recent(range), { $project: { name: 1, role: 1, status: 1, createdAt: 1 } }],
      } }]),
      run(ClientSubscription, [
        { $lookup: { from: SubscriptionPlan.collection.name, localField: "planId", foreignField: "_id",
          pipeline: [{ $project: { name: 1, currency: 1, basePrice: 1 } }], as: "plan" } },
        { $set: { plan: { $first: "$plan" }, usesCustomPrice: { $isNumber: "$customPrice" } } },
        { $set: {
          price: { $cond: ["$usesCustomPrice", "$customPrice", "$plan.basePrice"] },
          priceCurrency: { $cond: ["$usesCustomPrice", { $ifNull: ["$currency", "INR"] }, { $ifNull: ["$plan.currency", "INR"] }] },
        } },
        { $set: { assignedValue: { $cond: [
          { $and: [{ $isNumber: "$price" }, { $gte: ["$price", 0] },
            { $eq: [{ $toUpper: { $ifNull: ["$priceCurrency", ""] } }, "INR"] }] },
          "$price", null,
        ] } } },
        { $facet: {
          status: groupCount("status"), periods: periods(range), trend: trend(range, false, true),
          financial: monthlyValue(range),
          plans: [{ $group: { _id: "$planId", name: { $first: "$plan.name" }, count: { $sum: 1 },
            value: { $sum: "$assignedValue" } } }, { $sort: { count: -1, name: 1 } }],
          recent: [...recent(range), { $lookup: {
            from: Organization.collection.name, localField: "organizationId", foreignField: "_id",
            pipeline: [{ $project: { name: 1 } }], as: "organization",
          } }, { $project: { status: 1, createdAt: 1, plan: "$plan.name",
            name: { $arrayElemAt: ["$organization.name", 0] }, organizationId: 1 } }],
        } },
      ]),
      SubscriptionPlan.find().select("name isActive").lean().maxTimeMS(12000),
    ]);
    const count = (items, key) => items.find((item) => item._id === key)?.count || 0;
    const total = (items) => items.reduce((sum, item) => sum + item.count, 0);
    const period = (items) => {
      const { currentMonth = 0, previousMonthEquivalent = 0, selected = 0, previous = 0 } = items[0] || {};
      return { currentMonth, previousMonthEquivalent, selected, previous: range.start === null ? null : previous };
    };
    const assignedPlans = new Set(subscriptions.plans.map((plan) => String(plan._id)));
    const planDistribution = [...subscriptions.plans, ...plans
      .filter((plan) => !assignedPlans.has(String(plan._id)))
      .map(({ _id, name }) => ({ _id, name, count: 0, value: 0 }))];
    const activity = [
      ...organizations.recent.map((item) => ({ ...item, kind: item.franchiseId ? "franchise" : "organization" })),
      ...subscriptions.recent.map((item) => ({ ...item, kind: "subscription" })),
      ...users.recent.map(({ name, role, status, createdAt }) => ({ name, role, status, createdAt, kind: "user" })),
    ].sort((a, b) => b.createdAt - a.createdAt).slice(0, 9);
    const { total: assignedTotal = 0, currentMonth = 0, previousMonth = 0, selected = 0, unavailable = 0 } = subscriptions.financial[0] || {};
    return res.set("Cache-Control", "private, no-store").json({ success: true, data: {
      range: { preset: range.range, start: range.start === null ? null : dateKey(range.start),
        end: dateKey(Math.max(range.end - 1, range.start || 0)), grain: range.daily ? "day" : "month", timezone },
      summary: { totalOrganizations: total(organizations.status), activeOrganizations: count(organizations.status, "active"),
        inactiveOrganizations: count(organizations.status, "inactive"), totalUsers: total(users.roles),
        doctors: count(users.roles, "doctor"), patients: count(users.roles, "patient"), staff: count(users.roles, "staff"),
        activeSubscriptions: count(subscriptions.status, "active"), expiredSubscriptions: count(subscriptions.status, "expired"),
        totalPlans: plans.filter((plan) => plan.isActive).length },
      periods: { organizations: period(organizations.periods), subscriptions: period(subscriptions.periods), users: period(users.periods) },
      distributions: { organizationStatus: organizations.status, organizationTypes: organizations.types,
        userRoles: users.roles, subscriptionStatus: subscriptions.status, plans: planDistribution },
      trend: trendRows(range, organizations.trend, users.trend, subscriptions.trend),
      financial: { total: assignedTotal, currentMonth, previousMonth, selected, unavailable },
      activity,
    } });
  } catch (error) {
    return next(error);
  }
}

module.exports = { getPlatformAnalytics, resolveRange };
