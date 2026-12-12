require('dotenv').config();
const m=require('mongoose'),
b=require('bcryptjs'),
U=require('../models/User');
(async()=>{try{await m.connect(process.env.MONGO_URI);
    const email=(process.env.ADMIN_EMAIL||'admin@arogyaveda.local').toLowerCase();
    if(await U.findOne({email})){console.log('Admin already exists:',
      email);
      process.exit(0)}await U.create({name:process.env.ADMIN_NAME||'Arogyaveda Admin',
      email,
      password:await b.hash(process.env.ADMIN_PASSWORD||'Admin@12345',
      12),
      role:'admin'});
    console.log('Admin created:',
    email);
    process.exit(0)}catch(e){console.error(e.message);
    process.exit(1)}})();
