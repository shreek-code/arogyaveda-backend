const W=require('../models/WaterIntake'),
T=require('../models/HealthTip');
module.exports.water=async(req,
res,
next)=>{try{const d=new Date();
    d.setHours(0,
    0,
    0,
    0);
    const entries=await W.find({user:req.user._id,
      loggedAt:{$gte:d}}).sort({loggedAt:-1});
    res.json({success:true,
      totalMl:entries.reduce((s,
      x)=>s+x.amountMl,
      0),
      goalMl:2500,
      entries})}catch(e){next(e)}};
module.exports.addWater=async(req,
res,
next)=>{try{const amountMl=Number(req.body.amountMl);
    if(amountMl<1||amountMl>3000)return res.status(400).json({success:false,
      message:'Amount must be between 1 and 3000 ml.'});
    res.status(201).json({success:true,
      data:await W.create({user:req.user._id,
        amountMl})})}catch(e){next(e)}};
const { builtInTips, localizedTip } = require("../utils/localizedHealthTips");

module.exports.tips = async (req, res, next) => {
  try {
    let tips = await T.find({ published: true }).sort({ createdAt: -1 }).limit(50);
    if (!tips.length && !await T.exists({})) tips = builtInTips;
    const data = tips.map((tip) => localizedTip(tip, req.query.language));
    return res.json({ success: true, data });
  } catch (error) {
    return next(error);
  }
};
module.exports.createTip=async(req,
res,
next)=>{try{res.status(201).json({success:true,
      data:await T.create(req.body)})}catch(e){next(e)}};
