const P=require('../models/Product');
const seed=[{name:'Ashwagandha Wellness Capsules',
category:'Herbal Supplements',
description:'Traditional wellness supplement. Consult a qualified professional before use.',
price:399,
mrp:499,
stock:80,
featured:true,
image:'https://images.unsplash.com/photo-1607619056574-7b8d3ee536b2?auto=format&fit=crop&w=700&q=80'},
{name:'Amla Herbal Juice',
category:'Daily Wellness',
description:'A refreshing herbal wellness product for your daily routine.',
price:249,
mrp:299,
stock:60,
featured:true,
image:'https://images.unsplash.com/photo-1547592180-85f173990554?auto=format&fit=crop&w=700&q=80'},
{name:'Neem & Tulsi Skin Care',
category:'Skin Care',
description:'Plant-inspired care for a simple daily ritual.',
price:299,
mrp:349,
stock:45,
image:'https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b?auto=format&fit=crop&w=700&q=80'},
{name:'Triphala Herbal Blend',
category:'Herbal Supplements',
description:'Traditional herbal blend. Ask a qualified professional about suitability.',
price:349,
mrp:399,
stock:50,
featured:true,
image:'https://images.unsplash.com/photo-1615485500704-8e990f9900f4?auto=format&fit=crop&w=700&q=80'}];
module.exports.list=async(req,
res,
next)=>{try{const f={status:'active'};
if(req.query.q)f.name=new RegExp(String(req.query.q).replace(/[.*+?^${}()|[\]\\]/g,
'\\$&'),
'i');
if(req.query.category)f.category=req.query.category;
if(req.query.featured==='true')f.featured=true;
let data=await P.find(f).sort({featured:-1,
createdAt:-1}).limit(100);
if(!data.length&&!req.query.q&&!req.query.category&&await P.countDocuments()===0){await P.insertMany(seed);
data=await P.find(f)}res.json({success:true,
count:data.length,
data})}catch(e){next(e)}};
module.exports.create=async(req,
res,
next)=>{try{const{name,
price}=req.body;
if(!name||price===undefined)return res.status(400).json({success:false,
message:'Name and price are required.'});
const data=await P.create(req.body);
res.status(201).json({success:true,
data})}catch(e){next(e)}};
module.exports.update=async(req,
res,
next)=>{try{const data=await P.findByIdAndUpdate(req.params.id,
{$set:req.body},
{new:true,
runValidators:true});
if(!data)return res.status(404).json({success:false,
message:'Product not found.'});
res.json({success:true,
data})}catch(e){next(e)}};
module.exports.remove=async(req,
res,
next)=>{try{const data=await P.findByIdAndUpdate(req.params.id,
{status:'inactive'},
{new:true});
if(!data)return res.status(404).json({success:false,
message:'Product not found.'});
res.json({success:true,
data})}catch(e){next(e)}};
