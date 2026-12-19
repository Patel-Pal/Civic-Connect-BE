import { model, Schema, Types } from 'mongoose';
import { Issue } from '../models/Issue.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/apiError.js';
import { findIssue, validatePhoto, type Viewer } from './issue.service.js';

const commentSchema = new Schema({
  issue: {type:Schema.Types.ObjectId, required:true},
  author: {type:Schema.Types.ObjectId, required:true},
  name: {type:String, required:true},
  text: {type:String, default:''},
  photo: String,
  likes: {type:[Schema.Types.ObjectId], default:[]},
}, {timestamps:true});
commentSchema.index({issue:1, _id:-1});
const Comment=model('IssueComment',commentSchema);
const pollSchema=new Schema({
  issue:{type:Schema.Types.ObjectId,required:true},
  user:{type:Schema.Types.ObjectId,required:true},
  choices:{type:[String],required:true}
});
pollSchema.index({issue:1,user:1},{unique:true});
const Poll=model('IssueImpact',pollSchema);
export const dimensions=['life','movement','severity','people'];

export async function community(ref:string, viewer:Viewer, oldest:boolean, page:number) {
  const issue=(await findIssue(ref))._id;
  const user=new Types.ObjectId(viewer.userId!);
  const [comments,total,mine,breakdown,responses]=await Promise.all([
    Comment.find({issue}).sort({_id:oldest?1:-1}).skip((page-1)*25).limit(25).lean(),
    Comment.countDocuments({issue}), Poll.findOne({issue,user}).lean(),
    Poll.aggregate([{$match:{issue}},{$unwind:'$choices'},{$group:{_id:'$choices',n:{$sum:1}}}]),
    Poll.countDocuments({issue})
  ]);
  const counts=Object.fromEntries(breakdown.map(x=>[x._id,x.n]));
  return {total, page, hasMore:page*25<total,
    impact:{responses, mine:mine?.choices??[], percentages:Object.fromEntries(dimensions.map(key=>
      [key,responses?Math.round((counts[key]??0)*100/responses):0]))},
    comments:comments.map(c=>({id:String(c._id),name:c.name, text:c.text,at:c.createdAt,
      imageUrl:c.photo?viewer.base+c.photo:null, isMine:user.equals(c.author),
      likes:c.likes.length, liked:c.likes.some(id=>user.equals(id))}))};
}

export async function rateImpact(ref:string,user:string,choices:string[]){
  const issue=(await findIssue(ref))._id;
  await Poll.updateOne({issue,user},{$set:{choices:[...new Set(choices)]}},{upsert:true});
  return {saved:true};
}

export async function postEntry(ref:string,user:string,text:string,photo:string|undefined,update:boolean) {
  if(!text && !photo)throw new ApiError(400,'Add text or a photo');
  validatePhoto(photo);
  const issue=await findIssue(ref);
  if(update){
    const saved=await Issue.updateOne({_id:issue._id,status:issue.status},
      {$push:{history:{title:'Resident update',description:text||'New photo',imageUrl:photo,status:issue.status,at:new Date()}}});
    if(!saved.matchedCount)throw new ApiError(409,'Refresh the incident first');
    return {saved:true};
  }
  const profile=await User.findById(user).select('name').lean();
  const comment=await Comment.create({issue:issue._id, author:user,name:profile?.name??'Resident',text,photo});
  return {id:String(comment._id)};
}

export async function react(ref:string,user:string,id:string,action:'like'|'unlike'|'delete'){
  const issue=(await findIssue(ref))._id;
  if(action==='delete'){
    const removed=await Comment.deleteOne({issue,_id:id,author:user});
    if(!removed.deletedCount)throw new ApiError(404,'Comment not found');
  }else{
    const change=action==='like'?{$addToSet:{likes:new Types.ObjectId(user)}}:{$pull:{likes:new Types.ObjectId(user)}};
    const saved=await Comment.updateOne({issue,_id:id},change);
    if(!saved.matchedCount)throw new ApiError(404,'Comment not found');
  }
  return {saved:true};
}
