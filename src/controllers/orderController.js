const O=require('../models/Order'),
P=require('../models/Product');
module.exports.create=async(req,
res,
next)=>{try{const{items,
      address,
      paymentMethod}=req.body;
    if(!Array.isArray(items)||!items.length)return res.status(400).json({success:false,
      message:'Cart is empty.'});
    if(!address?.name||!address?.phone||!address?.line1||!address?.city||!address?.pincode)return res.status(400).json({success:false,
      message:'Complete the delivery address.'});
    let subtotal=0;
    const lines=[];
    for(const x of items){const p=await P.findOne({_id:x.productId||x.product,
        status:'active'}),
      qty=Math.max(1,
      Math.min(20,
      Number(x.quantity)||1));
      if(!p)return res.status(400).json({success:false,
        message:'A product is unavailable.'});
      if(p.stock<qty)return res.status(400).json({success:false,
        message:`Insufficient stock for ${p.name}.`});
      subtotal+=p.price*qty;
      lines.push({product:p._id,
        name:p.name,
        price:p.price,
        quantity:qty});
      p.stock-=qty;
      await p.save()}const shipping=subtotal>=999?0:49,
    data=await O.create({patient:req.user._id,
      items:lines,
      subtotal,
      shipping,
      total:subtotal+shipping,
      address,
      paymentMethod:paymentMethod||'pay_on_delivery'});
    res.status(201).json({success:true,
      message:'Order placed. No payment was collected in this demo.',
      data})}catch(e){next(e)}};
module.exports.list=async(req,
res,
next)=>{try{if(req.user.role==='admin' && req.user.organizationId)return res.status(403).json({success:false,message:'Platform operations access is required.'});
    const f=req.user.role==='patient'?{patient:req.user._id}:{};
    const data=await O.find(f).populate('patient',
    'name email').sort({createdAt:-1}).limit(200);
    res.json({success:true,
      count:data.length,
      data})}catch(e){next(e)}};
module.exports.update=async(req,
res,
next)=>{try{const u={};
    ['status',
    'paymentStatus'].forEach(k=>req.body[k]!==undefined&&(u[k]=req.body[k]));
    const data=await O.findByIdAndUpdate(req.params.id,
    {$set:u},
    {new:true,
      runValidators:true});
    if(!data)return res.status(404).json({success:false,
      message:'Order not found.'});
    res.json({success:true,
      data})}catch(e){next(e)}};
